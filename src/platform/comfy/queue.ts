import { create } from 'zustand'

import { t } from '../i18n'
import { api, send, viewUrl, withModelPaths, type FileRef, type PromptGraph } from './api'
import { JobError, machineOf } from './jobError'
import { withUniqueOutputs } from './outputNames'
import { CLIENT_ID, clientReady } from './ws'

const POLL_MS = 1500
const MAX_RETRY_MS = 15000
/** A poll that got no answer in this time is given up and sent again, so one stuck request cannot stop a job from finishing.
 * The history of a LAN job also brings the result files over, which takes longer. */
const POLL_TIMEOUT_MS = 30000
const LAN_POLL_TIMEOUT_MS = 600000

interface NodeError { class_type: string; errors: { message: string; details: string }[] }

function rejection(body: any, status: number): string {
  const node = Object.values<NodeError>(body?.node_errors ?? {}).find((n) => n.errors.length)
  if (node) {
    const { message, details } = node.errors[0]
    return `${node.class_type}: ${message}${details ? ` (${details.replace(/ not in \[.*$/s, '')})` : ''}`
  }
  const err = body?.error
  return err?.message ? `${err.message}${err.details ? `: ${err.details}` : ''}` : typeof err === 'string' ? err : `queue failed: ${status}`
}

let lanIds: string[] = []
let target = 'auto'
let known = false
const LAN_ID = 'srv:'
export const setLan = (ids: string[]) => { lanIds = ids; known = true }
export const setTarget = (next: string) => { target = next }

async function loadTargets() {
  if (known) return
  try {
    const [list, settings] = await Promise.all([api('/comfyreel/instances').then((r) => r.json()), api('/comfyreel/settings').then((r) => r.json())])
    setLan((list.instances as { id: string; enabled: boolean }[]).filter((i) => i.enabled).map((i) => i.id))
    setTarget(String(settings['generation-target'] ?? 'auto'))
  } catch {
    known = true
  }
}
const lanMode = () => lanIds.length > 0
const validTarget = (id: string) => (id === 'auto' || id === 'local' || lanIds.includes(id) ? id : null)
const defaultTarget = () => validTarget(target) ?? 'auto'
export const targetHosts = (): string[] => (!lanMode() || defaultTarget() === 'local' ? ['local'] : defaultTarget() === 'auto' ? ['local', ...lanIds] : [defaultTarget()])
const lanPath = (promptId: string) => promptId.slice(LAN_ID.length).replace(':', '/')

export async function queuePrompt(graph: PromptGraph, on?: string): Promise<string> {
  await Promise.all([loadTargets(), clientReady])
  const prompt = withUniqueOutputs(graph)
  const runOn = on ?? defaultTarget()
  const init = { method: 'POST', headers: { 'Content-Type': 'application/json' } }
  const res = !lanMode() || runOn === 'local'
    ? await api('/prompt', { ...init, body: JSON.stringify({ prompt: await withModelPaths(prompt), client_id: CLIENT_ID }) })
    : await api('/comfyreel/remote/prompt', { ...init, body: JSON.stringify({ prompt, client_id: CLIENT_ID, target: runOn }) })
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new JobError(rejection(body, res.status), body?.instance ?? (!lanMode() || runOn === 'auto' ? 'local' : runOn))
  const promptId = String(body.prompt_id)
  if (!lanMode() || runOn === 'local') freeCache()
  return promptId
}

/** ComfyUI reads its /free flags once a job ends, so they are set while this one is still queued: the node cache
 * goes away as the run finishes. Models stay loaded, and the next run still starts quickly. */
function freeCache() {
  void api('/free', send('POST', { free_memory: true })).catch(() => {})
}

export async function interrupt(promptId: string) {
  if (promptId.startsWith(LAN_ID)) {
    await api(`/comfyreel/remote/cancel/${lanPath(promptId)}`, { method: 'POST' })
    return
  }
  await api('/queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ delete: [promptId] }) })
  await api('/interrupt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt_id: promptId }) })
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Which of these jobs are still queued or running on their machine; one whose machine does not answer counts as still running. */
async function stillActive(ids: string[]): Promise<string[]> {
  const local = ids.filter((id) => !id.startsWith(LAN_ID))
  const q = local.length ? await api('/queue').then((r) => (r.ok ? r.json() : null)).catch(() => null) : null
  const here = q ? new Set<string>([...q.queue_running, ...q.queue_pending].map((item: unknown[]) => String(item[1]))) : null
  const lan = await Promise.all(ids.filter((id) => id.startsWith(LAN_ID)).map(async (id) => {
    const body = await api(`/comfyreel/remote/active/${lanPath(id)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null)
    return body?.active === false ? null : id
  }))
  return [...local.filter((id) => !here || here.has(id)), ...lan.filter((id): id is string => !!id)]
}

const STOP_POLL_MS = 1500
/** A job still running this long after its cancel is sent the interrupt again: a node that ignored it may have ended by then. */
const REINTERRUPT_MS = 10000

/** Resolves once none of these cancelled jobs is queued or running any more, on whichever machine they run. */
export async function untilStopped(ids: string[]) {
  let asked = Date.now()
  for (let left = await stillActive(ids); left.length; left = await stillActive(left)) {
    if (Date.now() - asked >= REINTERRUPT_MS) {
      asked = Date.now()
      for (const id of left) await interrupt(id).catch(() => {})
    }
    await sleep(STOP_POLL_MS)
  }
}

export interface QueueState { running: string[]; pending: string[]; progress?: number }

/** Polls in a row that a LAN job's instance did not answer before the job shows as waiting for that machine. */
const UNREACHABLE_AFTER = 3

/** LAN jobs whose instance stops answering while they run: prompt id → instance id. Their polls go on until it answers or the job is cancelled. */
export const useUnreachable = create<Record<string, string>>(() => ({}))

const instanceOf = (promptId: string) => promptId.slice(LAN_ID.length).split(':')[0]

function setUnreachable(promptId: string, on: boolean) {
  if (!!useUnreachable.getState()[promptId] === on) return
  useUnreachable.setState(({ [promptId]: _, ...rest }) => (on ? { ...rest, [promptId]: instanceOf(promptId) } : rest), true)
}

/** Whoever waits for a job still wants it; a poll stops when it no longer does. */
type Alive = () => boolean

const always: Alive = () => true

async function poll(path: string, timeout = POLL_TIMEOUT_MS, alive = always, promptId = ''): Promise<any> {
  let misses = 0
  try {
    for (let wait = POLL_MS; ; wait = Math.min(wait * 2, MAX_RETRY_MS)) {
      if (!alive()) throw new Error('cancelled')
      const res = await api(path, { signal: AbortSignal.timeout(timeout) }).catch(() => null)
      if (res?.ok) {
        const body = await res.json().catch(() => null)
        if (body) return body
      } else if (res && res.status < 500) throw new Error(`${path} failed: ${res.status}`)
      if (promptId.startsWith(LAN_ID) && ++misses >= UNREACHABLE_AFTER) setUnreachable(promptId, true)
      await sleep(wait)
    }
  } finally {
    if (promptId) setUnreachable(promptId, false)
  }
}

async function queueState(alive: Alive): Promise<QueueState> {
  const q = await poll('/queue', POLL_TIMEOUT_MS, alive)
  const ids = (items: unknown[][]) => items.map((item) => String(item[1]))
  return { running: ids(q.queue_running), pending: ids([...q.queue_pending].sort((a, b) => a[0] - b[0])) }
}

const historyPath = (promptId: string) => (promptId.startsWith(LAN_ID) ? `/comfyreel/remote/history/${lanPath(promptId)}` : `/history/${promptId}`)

export async function promptHistory(promptId: string, alive = always): Promise<any> {
  return (await poll(historyPath(promptId), promptId.startsWith(LAN_ID) ? LAN_POLL_TIMEOUT_MS : POLL_TIMEOUT_MS, alive, promptId))[promptId]
}

async function snapshot(promptId: string, alive: Alive): Promise<{ queue: QueueState; hist: any; queued: boolean }> {
  if (!promptId.startsWith(LAN_ID)) {
    const queue = await queueState(alive)
    return { queue, hist: await promptHistory(promptId, alive), queued: queue.running.includes(promptId) || queue.pending.includes(promptId) }
  }
  const hist = await promptHistory(promptId, alive)
  const ahead = hist?.status?.status_str === 'pending' ? Number(hist.status.ahead ?? 0) : -1
  const progress = typeof hist?.status?.progress === 'number' ? hist.status.progress as number : undefined
  return { queue: { running: [], pending: ahead < 0 ? [] : [...Array<string>(ahead).fill(''), promptId], progress }, hist, queued: false }
}

export async function waitForOutput<T>(promptId: string, pick: (outputs: Record<string, any>) => T | null, watch: (queue: QueueState) => boolean, alive: Alive): Promise<T> {
  let misses = 0
  for (;;) {
    const { queue, hist, queued } = await snapshot(promptId, alive)
    if (!watch(queue)) throw new Error('cancelled')
    if (hist) {
      misses = 0
      const messages: any[] = hist.status?.messages ?? []
      const err = messages.find((m) => m[0] === 'execution_error')
      if (err) throw new JobError(String(err[1]?.exception_message ?? 'execution failed'), machineOf(promptId))
      if (messages.some((m) => m[0] === 'execution_interrupted')) throw new Error(t('job.interrupted'))
      if (hist.status?.status_str === 'error') throw new JobError('execution failed', machineOf(promptId))
      const value = hist.outputs ? pick(hist.outputs) : null
      if (value !== null) return value
      if (hist.status?.completed) throw new Error('the workflow produced no output')
    } else if (!queued && ++misses >= 2) {
      throw new Error(t('job.lost'))
    }
    await sleep(POLL_MS)
  }
}

const filesOf = (out: Record<string, any> | undefined): string[] => {
  const items: FileRef[] = out ? [...(out.images ?? []), ...(out.videos ?? []), ...(out.gifs ?? []), ...(out.audio ?? []), ...(out['3d'] ?? [])] : []
  return items.map(viewUrl)
}

/** `alive` says whether the job is still wanted: it ends the wait, also while the job's machine cannot be reached. */
export function waitForFiles(promptId: string, node: string, watch: (queue: QueueState) => boolean = () => true, alive = always): Promise<string[]> {
  return waitForOutput(promptId, (outputs) => {
    const files = filesOf(outputs[node])
    return files.length ? files : null
  }, watch, alive)
}

export function waitForText(promptId: string, node: string): Promise<string> {
  return waitForOutput(promptId, (outputs) => outputs[node]?.text?.[0] ?? null, () => true, always)
}
