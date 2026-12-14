import { create } from 'zustand'

import type { PromptGraph } from '../platform/comfy/api'
import type { Preview } from '../platform/comfy/binary'
import { interrupt, queuePrompt, untilStopped, waitForFiles, type QueueState } from '../platform/comfy/queue'
import { buildGraph, canGenerate, inputKey, isH3, write, writes } from './generate'
import { chainLorasOn } from './loras'
import { shortId } from '../platform/id'
import { jobFiles, remember, withExtras } from './results'
import type { Built } from './ops'
import { chainDef } from './chains'
import { regenerated, scriptError } from '../script/script'
import { isEdit, isKind, newNodeId, nodeById, useReel, type ChainPlan, type Job, type ReelNode } from '../canvas/store'
import { flush, pull } from '../canvas/sync'
import { finishRender } from '../timeline/export'
import { onComfyEvent, PREVIEW } from '../platform/comfy/ws'
import { clearPreview, setExecuting, showPreview } from './previews'
import { failure } from './failure'
import { askAgain } from '../platform/llm'
import { t } from '../platform/i18n'
import { rememberUse } from './lastUsed'
import { pendingAsset, rerunAsset } from '../charstudio/assets'

const AGENT_JOB = 'agent-'

export interface JobKind {
  prefix: string
  owns: (node: ReelNode) => boolean
  run: (nodeId: string) => Promise<void>
  stop: (node: ReelNode) => void
  resume: (node: ReelNode) => void
  sweep: () => void
}

let kinds: JobKind[] = []

const kindOf = (jobId: string) => kinds.find((k) => jobId.startsWith(k.prefix))

export type Phase = { ahead: number } | { since: number }

export const usePhase = create<Record<string, Phase>>(() => ({}))

export const usePrepared = create<Record<string, number>>(() => ({}))

export const useExecuting = create<Record<string, boolean>>(() => ({}))

/**
 * Jobs whose ComfyUI is loading weights right now, which can take minutes when VRAM is full. Loader nodes only read the files:
 * ComfyUI moves the weights in when a sampler or text encoder that uses them starts, before its first progress tick.
 */
export const useLoadingModels = create<Record<string, boolean>>(() => ({}))

/** [current, total] for jobs whose steps are not a chain plan (long video) */
export const useSteps = create<Record<string, [number, number]>>(() => ({}))

export const setSteps = (jobId: string, steps: [number, number] | null) => useSteps.setState(({ [jobId]: _, ...rest }) => (steps ? { ...rest, [jobId]: steps } : rest), true)

const sizes = new Map<string, number>()
const cached = new Map<string, number>()
const loaders = new Map<string, Set<string>>()
const modelLoaders = new Map<string, Set<string>>()
const modelUsers = new Map<string, Set<string>>()
const ticked = new Map<string, Set<string>>()

/** Loader nodes that read model weights, as opposed to LoadImage / LoadVideo / LoadAudio. */
export const isModelLoader = (classType: string) => /Loader|Load(Checkpoint|Diffusion|Model)/.test(classType) && !/^Load(Image|Video|Audio)/.test(classType)

const isLinkTo = (v: unknown, ids: Set<string>) => Array.isArray(v) && typeof v[0] === 'string' && ids.has(v[0])

/** Nodes that load a model's weights when they start: samplers and text encoders fed by a model loader (VAE loads are quick and left out). */
export function weightUsers(graph: PromptGraph): Set<string> {
  const heavy = new Set(Object.keys(graph).filter((k) => isModelLoader(graph[k].class_type) && !/VAE/.test(graph[k].class_type)))
  return new Set(Object.keys(graph).filter((k) => !heavy.has(k) && ((/Sampler/.test(graph[k].class_type) && ('guider' in graph[k].inputs || 'model' in graph[k].inputs))
    || Object.values(graph[k].inputs).some((v) => isLinkTo(v, heavy)))))
}

/** Whether `node` of the prompt is loading weights: a model loader, or a weight user that has not ticked its progress yet. */
const loadingIn = (promptId: string, node: string) => !!modelLoaders.get(promptId)?.has(node) || (!!modelUsers.get(promptId)?.has(node) && !ticked.get(promptId)?.has(node))

const tick = (promptId: string, node: string) => {
  if (!ticked.has(promptId)) ticked.set(promptId, new Set())
  ticked.get(promptId)!.add(node)
}

/** After a websocket reconnect ComfyUI repeats the running node without its prompt id: that is the job of ours ComfyUI runs now. */
const runningHere = () => [...sizes.keys()].filter((id) => { const p = usePhase.getState()[id]; return p && 'since' in p }).pop()

const setLoading = (promptId: string, on: boolean) => {
  if (!!useLoadingModels.getState()[promptId] !== on) useLoadingModels.setState(({ [promptId]: _, ...rest }) => (on ? { ...rest, [promptId]: true } : rest), true)
}

const queuedHere = new Set<string>()

const followed = new Set<string>()

const unfollow = (promptId: string) => {
  followed.delete(promptId)
  clearPreview(promptId)
}

export const queuedThisSession = (promptId: string) => queuedHere.has(promptId)

const runsOf = (job: Job | null | undefined) => (job ? [job.id, ...(job.queue ?? [])] : [])

const live = (nodeId: string, promptId: string) => runsOf(nodeById(nodeId)?.data.job).includes(promptId)

const without = (job: Job, promptId: string): Job | null => {
  const [id, ...queue] = runsOf(job).filter((p) => p !== promptId)
  return id ? { ...job, id, queue } : null
}

/** Keeps the queue position of `promptId`, or when it started running, under `key`. */
function place(key: string, promptId: string, queue: QueueState) {
  const at = queue.pending.indexOf(promptId)
  const prev = usePhase.getState()[key]
  if (at >= 0) usePhase.setState({ [key]: { ahead: queue.running.length + at } })
  else if (!prev || 'ahead' in prev) usePhase.setState({ [key]: { since: Date.now() } })
  if (queue.progress !== undefined && useReel.getState().progress[promptId] === undefined) useReel.getState().setProgress(promptId, queue.progress)
}

function track(nodeId: string, promptId: string, queue: QueueState): boolean {
  if (!live(nodeId, promptId)) return false
  place(promptId, promptId, queue)
  return true
}

function forget(promptId: string) {
  unfollow(promptId)
  useReel.getState().setProgress(promptId, null)
  setSteps(promptId, null)
  usePhase.setState(({ [promptId]: _, ...rest }) => rest, true)
  usePrepared.setState(({ [promptId]: _, ...rest }) => rest, true)
  useExecuting.setState(({ [promptId]: _, ...rest }) => rest, true)
  setLoading(promptId, false)
  sizes.delete(promptId)
  cached.delete(promptId)
  loaders.delete(promptId)
  modelLoaders.delete(promptId)
  modelUsers.delete(promptId)
  ticked.delete(promptId)
}

async function watch(nodeId: string, promptId: string, result: string) {
  const { patch } = useReel.getState()
  followed.add(promptId)
  try {
    const { files, extra } = await jobFiles(nodeById(nodeId)?.data.job, promptId, result, (queue) => track(nodeId, promptId, queue), () => live(nodeId, promptId))
    const node = nodeById(nodeId)
    if (!node?.data.job || !live(nodeId, promptId)) return
    const render = isEdit(node)
    const job = without(node.data.job, promptId)
    const done = render ? {} : { outputs: [...files, ...node.data.outputs], current: 0, ...withExtras(node, files, extra) }
    patch(nodeId, { ...done, job, ...(job ? {} : { error: node.data.failedJob ? node.data.error : '' }) })
    const owner = render ? files[0] && finishRender(nodeId, files[0], node.data.job.target) : node
    if (owner) remember(owner, files)
  } catch (e) {
    const job = nodeById(nodeId)?.data.job
    if (!job || !live(nodeId, promptId)) return
    const failed = await failure(e)
    if (live(nodeId, promptId)) patch(nodeId, { job: without(nodeById(nodeId)!.data.job!, promptId), ...failed, failedJob: promptId })
  } finally {
    forget(promptId)
  }
}

/**
 * Queues a job that a feature away from the canvas nodes follows itself (the opening editor), with the bookkeeping node jobs get:
 * its queue place, model loading and progress show through the same stores.
 */
export const queueJob = (graph: PromptGraph, runOn?: string) => enqueue(graph, runOn)

/** Waits for the files of a job from `queueJob` while `alive` says it is still wanted. */
export async function followJob(promptId: string, result: string, alive: () => boolean): Promise<string[]> {
  followed.add(promptId)
  try {
    return await waitForFiles(promptId, result, (queue) => {
      if (!alive()) return false
      place(promptId, promptId, queue)
      return true
    }, alive)
  } finally {
    forget(promptId)
  }
}

const held = (id: string, fn: () => Promise<void>) => (navigator.locks ? navigator.locks.request(`comfyreel-job-${id}`, fn) : fn())

/** Prompts and chain jobs this tab follows or waits to follow. */
const tended = new Set<string>()

async function tend(id: string, fn: () => Promise<void>) {
  if (tended.has(id)) return
  tended.add(id)
  try {
    await fn()
  } finally {
    tended.delete(id)
  }
}

/** How long a job waits for the newest copy of the project before it is followed on the copy at hand. */
const PULL_WAIT_MS = 4000

const within = (work: Promise<unknown>, ms: number) => Promise.race([work.catch(() => {}), new Promise((resolve) => setTimeout(resolve, ms))])

// following a job must not hang on the project: a request for it that fails or never answers would leave a finished job undelivered
const follow = (nodeId: string, promptId: string, result: string) => tend(promptId, () => held(promptId, async () => {
  await within(pull(), PULL_WAIT_MS)
  if (!live(nodeId, promptId)) return
  await watch(nodeId, promptId, result)
  void flush()
}))

async function compose(nodeId: string, jobId: string, again = false) {
  const { patch } = useReel.getState()
  try {
    const text = again ? await askAgain(jobId, () => nodeById(nodeId)?.data.job?.id === jobId) : await write(nodeById(nodeId)!, jobId)
    const node = nodeById(nodeId)
    if (node?.data.job?.id !== jobId) return
    if (text === null) return patch(nodeId, { job: null, error: t('job.writeLost') })
    const kept = node.data.text.trim() ? [node.data.text] : []
    const versions = isKind(node, 'text') ? node.data.versions ?? [] : []
    patch(nodeId, isKind(node, 'script') ? { script: regenerated(node, text), job: null, error: '' } : { text, versions: [...new Set([...versions, ...kept, text])], job: null, error: '' })
  } catch (e) {
    const node = nodeById(nodeId)
    if (node?.data.job?.id === jobId) patch(nodeId, { job: null, error: isKind(node, 'script') ? scriptError(e) : e instanceof Error ? e.message : String(e) })
  }
}

const CHAIN_JOB = 'chain-'

function startChain(nodeId: string, plan: ChainPlan, genKey: string) {
  const id = CHAIN_JOB + shortId()
  queuedHere.add(id)
  useReel.getState().patch(nodeId, { job: { id, started: Date.now(), result: '', chain: { plan, done: [] } }, genKey })
  void tend(id, () => held(id, () => driveChain(nodeId, id)))
}

const chainOf = (nodeId: string, jobId: string) => {
  const job = nodeById(nodeId)?.data.job
  return job?.id === jobId ? job : null
}

async function driveChain(nodeId: string, jobId: string) {
  const { patch, setProgress } = useReel.getState()
  let inner = ''
  const mirror = useReel.subscribe((s) => {
    const job = chainOf(nodeId, jobId)
    if (!job?.chain || !inner) return
    const value = (job.chain.done.length + (s.progress[inner] ?? 0)) / job.chain.plan.steps
    if (s.progress[jobId] !== value) setProgress(jobId, value)
  })
  try {
    for (;;) {
      const job = chainOf(nodeId, jobId)
      if (!job?.chain) return
      const { plan, done } = job.chain
      let { prompt, result } = job.chain
      if (!prompt) {
        const def = chainDef(plan.kind)
        if (!def) throw new Error(`unknown job kind ${plan.kind}`)
        const built = await def.step(nodeById(nodeId)!, plan, done.length, done)
        if (!chainOf(nodeId, jobId)) return
        prompt = await enqueue(plan.loras?.length ? chainLorasOn(built.graph, plan.loras, isH3) : built.graph, built.runOn)
        result = built.result
        patch(nodeId, { job: { ...chainOf(nodeId, jobId)!, chain: { plan, done, prompt, result } } })
      }
      inner = prompt
      followed.add(prompt)
      setProgress(jobId, done.length / plan.steps)
      const step = prompt
      const files = await waitForFiles(step, result!, (queue) => {
        if (!chainOf(nodeId, jobId)) return false
        place(jobId, step, queue)
        if (useExecuting.getState()[step]) useExecuting.setState({ [jobId]: true })
        return true
      }, () => !!chainOf(nodeId, jobId))
      setProgress(step, null)
      unfollow(step)
      const now = chainOf(nodeId, jobId)
      if (!now) return
      if (done.length + 1 < plan.steps) {
        patch(nodeId, { job: { ...now, chain: { plan, done: [...done, files] } } })
        continue
      }
      deliver(nodeId, files)
      await chainDef(plan.kind)?.finish?.(nodeId, plan, [...done, files])
      return
    }
  } catch (e) {
    const job = chainOf(nodeId, jobId)
    if (job) patch(nodeId, { job: null, ...await failure(e), failedJob: job.chain?.prompt ?? jobId })
  } finally {
    mirror()
    if (inner) unfollow(inner)
    setProgress(jobId, null)
    usePhase.setState(({ [jobId]: _, ...rest }) => rest, true)
    useExecuting.setState(({ [jobId]: _, ...rest }) => rest, true)
    await flush()
  }
}

function deliver(nodeId: string, files: string[]) {
  const node = nodeById(nodeId)
  if (!node) return
  useReel.getState().patch(nodeId, { outputs: [...files, ...node.data.outputs], current: 0, job: null, error: '' })
  remember(node, files)
}

/**
 * ComfyUI starts a job before the answer to its queue request has been read here, so the first events (a cached graph goes
 * straight to its one long node) come for a prompt id nothing knows yet. They are kept for a moment and handled once it is known.
 */
const EARLY_MS = 30000
const EARLY_MAX = 64
const early = new Map<string, { at: number; events: [type: string, data: unknown][] }>()
const onEvent: Record<string, (data: any) => void> = {}

function keepEarly(promptId: string, type: string, data: unknown) {
  // a job found running after a reload is never queued here: its previews still need the prompt that runs
  if (type === 'executing') setExecuting((data as { node?: string | null }).node ? promptId : null)
  const now = Date.now()
  for (const [id, kept] of early) if (now - kept.at > EARLY_MS) early.delete(id)
  const kept = early.get(promptId) ?? { at: now, events: [] }
  if (kept.events.length < EARLY_MAX) kept.events.push([type, data])
  early.set(promptId, kept)
}

async function enqueue(graph: PromptGraph, runOn?: string): Promise<string> {
  const id = await queuePrompt(graph, runOn)
  queuedHere.add(id)
  sizes.set(id, Object.keys(graph).length)
  loaders.set(id, new Set(Object.keys(graph).filter((k) => /Load/.test(graph[k].class_type))))
  modelLoaders.set(id, new Set(Object.keys(graph).filter((k) => isModelLoader(graph[k].class_type))))
  modelUsers.set(id, weightUsers(graph))
  const kept = early.get(id)
  early.delete(id)
  for (const [type, data] of kept?.events ?? []) onEvent[type]?.(data)
  return id
}

/** Nodes whose run is being built: a second run of one of them before its job is set is dropped. */
const starting = new Set<string>()

export const isStarting = (nodeId: string) => starting.has(nodeId)

export const run = (nodeId: string) => runOn(nodeId)

/** Runs a node's generation on machine `on` instead of the chosen one: a failure offers another machine that has what it needs. */
export async function runOn(nodeId: string, on?: string) {
  if (starting.has(nodeId)) return
  starting.add(nodeId)
  try {
    return await start(nodeId, on)
  } finally {
    starting.delete(nodeId)
  }
}

async function start(nodeId: string, on?: string) {
  const node = nodeById(nodeId)
  if (!node || node.data.job) return
  const asset = pendingAsset(node)
  if (asset) return void rerunAsset(asset)
  if (!canGenerate(node)) return
  const kind = kinds.find((k) => k.owns(node))
  if (kind) return void kind.run(nodeId)
  if (!node.data.op) rememberUse(node.type, { model: node.data.model, ratio: (node.data.settings as { ratio?: string }).ratio })
  const { patch } = useReel.getState()
  patch(nodeId, { error: '', errorDetail: undefined, retryOn: undefined, failedJob: undefined })
  try {
    const genKey = inputKey(node)
    if (writes(node)) {
      const id = AGENT_JOB + shortId()
      patch(nodeId, { job: { id, started: Date.now(), result: '' }, genKey })
      // saved at once, so the prompt and the running job are there when the page comes back
      void flush()
      void held(id, () => compose(nodeId, id))
      return
    }
    const first = await buildGraph(node)
    if (first.chain) {
      startChain(nodeId, first.chain, genKey)
      return
    }
    const runs = node.type === 'video' && !node.data.op ? Math.max(1, Math.min(4, node.data.settings.count)) : 1
    const builds = [first]
    for (let i = 1; i < runs; i++) builds.push(await buildGraph(node, i))
    const ids: string[] = []
    try {
      for (const b of builds) ids.push(await enqueue(b.graph, b.runOn ?? on))
    } catch (e) {
      for (const id of ids) void interrupt(id)
      throw e
    }
    patch(nodeId, { job: { id: ids[0], started: Date.now(), result: first.result, queue: ids.slice(1), outputs: first.outputs, ...(isEdit(node) ? { target: newNodeId('video') } : {}) }, genKey })
    ids.forEach((id) => void follow(nodeId, id, first.result))
  } catch (e) {
    patch(nodeId, await failure(e))
  }
}

export async function runBuilt(nodeId: string, { graph, result, runOn }: Built) {
  const id = await enqueue(graph, runOn)
  useReel.getState().patch(nodeId, { job: { id, started: Date.now(), result, queue: [] } })
  void follow(nodeId, id, result)
}

/** Nodes whose cancelled job is still on its machine (node id → when cancel was pressed): they show as cancelling until it has stopped. */
export const useCancelling = create<Record<string, number>>(() => ({}))

/** Sends the cancel for these prompts and keeps `nodeId` shown as cancelling until their machine has stopped them all. */
export async function stopPrompts(nodeId: string, ids: string[]) {
  useCancelling.setState({ [nodeId]: Date.now() })
  try {
    for (const id of ids) await interrupt(id)
    await untilStopped(ids)
  } finally {
    useCancelling.setState(({ [nodeId]: _, ...rest }) => rest, true)
  }
}

export async function cancel(nodeId: string) {
  const node = nodeById(nodeId)
  const job = node?.data.job
  if (!job) return
  useReel.getState().patch(nodeId, { job: null })
  const kind = kindOf(job.id)
  if (kind) return kind.stop(node)
  if (job.id.startsWith(AGENT_JOB)) return
  await stopPrompts(nodeId, job.chain?.prompt ? [job.chain.prompt] : [...(job.queue ?? []), job.id])
}

/** Follows every ComfyUI job on the canvas that nothing in this tab follows: after a reload, and for a job whose follower ended early. */
function adopt() {
  for (const node of useReel.getState().nodes) {
    const job = node.data.job
    if (!job || kindOf(job.id) || job.id.startsWith(AGENT_JOB)) continue
    if (job.chain) {
      const go = () => driveChain(node.id, job.id)
      void tend(job.id, async () => { await (navigator.locks ? navigator.locks.request(`comfyreel-job-${job.id}`, { ifAvailable: true }, (lock) => (lock ? go() : undefined)) : go()) })
    }
    else for (const id of runsOf(job)) void follow(node.id, id, job.result)
  }
}

function resume() {
  for (const k of kinds) k.sweep()
  const { nodes } = useReel.getState()
  for (const node of nodes) {
    const job = node.data.job
    const kind = job && kindOf(job.id)
    if (kind) kind.resume(node)
    // a writing job whose page went away is collected from the server, which kept it running
    else if (job?.id.startsWith(AGENT_JOB)) {
      const collect = () => (writes(node) ? compose(node.id, job.id, true) : useReel.getState().patch(node.id, { job: null }))
      void (navigator.locks ? navigator.locks.request(`comfyreel-job-${job.id}`, { ifAvailable: true }, (lock) => (lock ? collect() : undefined)) : collect())
    }
  }
  adopt()
}

/** How often the canvas is checked for a running job nobody follows: its result then comes from the history, whatever the socket missed. */
const ADOPT_MS = 5000

export function startJobs(extra: JobKind[]): () => void {
  kinds = extra
  const on = <T extends { prompt_id?: string }>(type: string, handle: (d: T) => void) => {
    onEvent[type] = handle
    return onComfyEvent(type, (d: T) => (d?.prompt_id && !sizes.has(d.prompt_id) ? keepEarly(d.prompt_id, type, d) : handle(d)))
  }
  const stops = [
    onComfyEvent('progress', (d: { prompt_id?: string; value?: number; max?: number; node?: string }) => {
      if (d?.prompt_id && d.max) useReel.getState().setProgress(d.prompt_id, Number(d.value) / Number(d.max))
      if (d?.prompt_id && d.node && sizes.has(d.prompt_id)) {
        tick(d.prompt_id, d.node)
        setLoading(d.prompt_id, false)
      }
    }),
    onComfyEvent(PREVIEW, (p: Preview) => showPreview(p, (id) => followed.has(id))),
    on('executing', (d: { prompt_id?: string; node?: string | null }) => {
      const promptId = d?.prompt_id ?? (d?.node ? runningHere() : undefined)
      setExecuting(d?.node && promptId ? promptId : null)
      if (!promptId || !d.node || !sizes.has(promptId)) return
      setLoading(promptId, loadingIn(promptId, d.node))
      if (!loaders.get(promptId)?.has(d.node)) useExecuting.setState({ [promptId]: true })
    }),
    on('execution_cached', (d: { prompt_id: string; nodes: string[] }) => {
      if (sizes.has(d.prompt_id)) cached.set(d.prompt_id, d.nodes.length)
    }),
    on('progress_state', (d: { prompt_id: string; nodes: Record<string, { state: string; value?: number }> }) => {
      const total = sizes.get(d.prompt_id)
      if (!total) return
      const done = Object.values(d.nodes).filter((n) => n.state === 'finished').length + (cached.get(d.prompt_id) ?? 0)
      usePrepared.setState({ [d.prompt_id]: Math.min(1, done / total) })
      const running = Object.entries(d.nodes).filter(([, n]) => n.state === 'running')
      for (const [id, n] of running) if (Number(n.value) > 0) tick(d.prompt_id, id)
      if (running.length) setLoading(d.prompt_id, running.some(([id]) => loadingIn(d.prompt_id, id)))
    }),
  ]
  resume()
  const sweep = setInterval(adopt, ADOPT_MS)
  return () => {
    clearInterval(sweep)
    kinds = []
    for (const stop of stops) stop()
  }
}
