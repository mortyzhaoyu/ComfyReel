import { create } from 'zustand'

import { call, send, type PromptGraph } from '../platform/comfy/api'
import { readPref, writePref } from '../platform/comfy/userStore'
import { t } from '../platform/i18n'
import { objectInfo } from '../actions/objectInfo'
import { asApiWorkflow, asModel, checkWorkflow, CUSTOM_ACTIONS, dropEmptySlots, emptySlots, fillWorkflow, findMarkers, outputOf, parseApiWorkflow, SLOT_MARKERS, specOf, type CustomAction, type CustomValues, type Markers } from './customMarkers'
import { missingNeeds, needText, type Need } from './customNeeds'
import { describeRoute, ROUTES, rulesText, type Own } from './routes'
import type { Built } from './ops'

const TOOLS = 'tool-workflows'

const url = (action: CustomAction, file = '') => `/comfyreel/custom-workflows/${action}${file && `/${encodeURIComponent(file)}`}`

type Files = Partial<Record<CustomAction, string[]>>
type Slots = Record<keyof typeof SLOT_MARKERS, number>

/** The uploaded workflows by feature, the workflow each tool runs (route id -> a file of its feature), and how many references each
 * workflow of a slot feature takes, by custom model id. */
export const useWorkflowConfig = create<{ files: Files; tools: Record<string, string>; open: boolean; refSlots: Record<string, Slots> }>(() => ({
  files: {}, tools: {}, open: false, refSlots: {},
}))

const baseOf = (tool: string) => ROUTES.find((r) => r.id === tool)?.uses

/** The tool that is a tool feature's own, e.g. the cutout tool for the cutout feature. */
const ownTool = (action: CustomAction) => ROUTES.find((r) => r.own && r.uses === action)?.id

const PREFIX = 'custom:'

export const customId = (action: CustomAction, file: string) => `${PREFIX}${action}:${file.replace(/\.json$/, '')}`

/** The feature and file of a custom model id. */
export function customRef(id: string): { action: CustomAction; file: string } | undefined {
  const [, action, name] = /^custom:(\w+)(?::(.+))?$/.exec(id) ?? []
  const feature = CUSTOM_ACTIONS.find((a) => a.id === action)?.id
  return feature && asModel(feature) ? { action: feature, file: name ? `${name}.json` : '' } : undefined
}

export const listCustomWorkflows = async (action: CustomAction) => (await call<{ files: string[] }>(url(action)))?.files ?? []

export const readCustomWorkflow = (action: CustomAction, file: string) => call<PromptGraph>(url(action, file))

export async function loadWorkflowConfig() {
  const [tools, rows] = await Promise.all([readPref<Record<string, string>>(TOOLS, {}), Promise.all(CUSTOM_ACTIONS.map(async ({ id }) => [id, await listCustomWorkflows(id)] as const))])
  const files: Files = Object.fromEntries(rows)
  const kept = Object.entries(tools).filter(([tool, file]) => { const base = baseOf(tool); return !!base && !!files[base]?.includes(file) })
  useWorkflowConfig.setState({ files, tools: Object.fromEntries(kept) })
  await loadRefSlots()
}

const SLOT_ACTIONS = CUSTOM_ACTIONS.filter((a) => a.slots).map((a) => a.id)

async function loadRefSlots() {
  const { files } = useWorkflowConfig.getState()
  const rows = await Promise.all(SLOT_ACTIONS.flatMap((action) => (files[action] ?? []).map(async (file) => {
    const graph = await readCustomWorkflow(action, file).catch(() => null)
    const markers = graph && findMarkers(graph)
    const count = (kind: keyof Slots) => SLOT_MARKERS[kind].filter((m) => markers![m]).length
    return markers ? [[customId(action, file), { image: count('image'), video: count('video'), audio: count('audio') }] as const] : []
  })))
  useWorkflowConfig.setState({ refSlots: Object.fromEntries(rows.flat()) })
}

async function refreshFiles(action: CustomAction) {
  const list = await listCustomWorkflows(action)
  useWorkflowConfig.setState((s) => ({ files: { ...s.files, [action]: list } }))
  if (specOf(action).slots) await loadRefSlots()
}

/** The workflows picked for tools that can be read, by tool. */
export async function ownWorkflows(tools: Record<string, string>): Promise<Record<string, Own>> {
  const rows = await Promise.all(Object.entries(tools).map(async ([tool, file]) => {
    const base = baseOf(tool)
    return [tool, { file, graph: (base && await readCustomWorkflow(base, file).catch(() => null)) || undefined }] as const
  }))
  return Object.fromEntries(rows)
}

/** Lets a tool run one of its feature's files, or with null its built-in workflow again. */
export async function setToolWorkflow(tool: string, file: string | null) {
  const next = { ...useWorkflowConfig.getState().tools }
  if (file) next[tool] = file
  else delete next[tool]
  useWorkflowConfig.setState({ tools: next })
  await writePref(TOOLS, next)
}

/** Saves an uploaded workflow. A tool feature's own tool runs it from then on; a generation feature lists it as a model. */
export async function saveCustomWorkflow(action: CustomAction, name: string, graph: PromptGraph): Promise<string> {
  const file = name.replace(/[\\/:*?"<>|]/g, '_').replace(/(\.api)?\.json$/i, '') + '.json'
  await call(url(action, file), send('PUT', graph))
  await refreshFiles(action)
  const tool = ownTool(action)
  if (tool) await setToolWorkflow(tool, file)
  return file
}

export async function deleteCustomWorkflow(action: CustomAction, file: string) {
  for (const [tool, own] of Object.entries(useWorkflowConfig.getState().tools)) if (own === file && baseOf(tool) === action) await setToolWorkflow(tool, null)
  await call(url(action, file), { method: 'DELETE' })
  await refreshFiles(action)
}

export type Adapt = (graph: PromptGraph, markers: Markers, result: string) => void

const MEDIA = ['image', 'image2', 'last', 'mask', 'video', 'audio'] as const

/** The workflow a tool runs: the file picked for it; the feature's own tool when no tool is named. */
const pickedFile = (action: CustomAction, tool = ownTool(action)) => (tool && baseOf(tool) === action ? useWorkflowConfig.getState().tools[tool] : undefined)

async function dropEmpty(graph: PromptGraph, markers: Markers, values: CustomValues) {
  if (emptySlots(markers, values).length) dropEmptySlots(graph, markers, values, await objectInfo().catch(() => undefined))
}

async function filled(action: CustomAction, file: string | undefined, values: CustomValues, adapt?: Adapt): Promise<Built | null> {
  const graph = file ? await readCustomWorkflow(action, file) : null
  if (!file || !graph) return null
  const { markers, errors } = checkWorkflow(graph, action)
  if (errors.length) throw new Error(`${file}: ${errors.join(' ')}`)
  const { required, optional, slots } = specOf(action)
  for (const marker of [...MEDIA, ...(slots ? Object.values(SLOT_MARKERS).flat() : [])]) {
    if (values[marker] && !markers[marker]) throw new Error(t('customWorkflows.unusedInput', file, `@${marker}`))
    if (!slots && markers[marker] && !values[marker] && [...required, ...optional].includes(marker)) throw new Error(t('customWorkflows.needsInput', file, `@${marker}`))
  }
  if (values.lyrics && !markers.lyrics) throw new Error(t('customWorkflows.unusedLyrics', file))
  fillWorkflow(graph, markers, values)
  if (slots) await dropEmpty(graph, markers, values)
  const result = outputOf(graph, markers)!
  adapt?.(graph, markers, result)
  return { graph, result }
}

/** The workflow picked for a tool feature's own tool, filled; null while the tool runs its built-in one. */
export const customGraph = (action: CustomAction, values: CustomValues, adapt?: Adapt) => filled(action, pickedFile(action), values, adapt)

export interface Resolved { graph: PromptGraph; markers: Markers; result: string; file: string }

/** The workflow picked for a tool, filled, when it has everything the caller needs; null means use the built-in one. */
export async function resolveCustom(action: CustomAction, values: CustomValues, needs: Need[] = [], tool?: string): Promise<Resolved | null> {
  const file = pickedFile(action, tool)
  const graph = file ? await readCustomWorkflow(action, file) : null
  if (!file || !graph) return null
  const { markers, errors } = checkWorkflow(graph, action)
  if (errors.length) throw new Error(`${file}: ${errors.join(' ')}`)
  const { required, optional, slots } = specOf(action)
  const usable = [...required, ...optional]
  const media = MEDIA.filter((m) => m !== 'image2' && usable.includes(m)).map((m): Need => (values[m] ? m : `!${m}`))
  const missing = missingNeeds(graph, markers, [...needs, ...media, ...(values.image2 ? ['image2' as const] : [])])
  if (missing.length) {
    console.info(`ComfyReel: ${file} ${missing.map(needText).join(', ')}; the built-in workflow runs instead`)
    return null
  }
  fillWorkflow(graph, markers, values)
  if (slots) await dropEmpty(graph, markers, values)
  return { graph, markers, result: outputOf(graph, markers)!, file }
}

/** The workflow behind a custom model id, filled. */
export async function customModel(id: string, values: CustomValues, adapt?: Adapt): Promise<Built> {
  const ref = customRef(id)!
  const built = await filled(ref.action, ref.file, values, adapt)
  if (!built) throw new Error(t('customWorkflows.gone', t(`customWorkflows.action.${ref.action}`)))
  return built
}

/** Writes the node's Steps value into the @steps node, or into every node that takes steps when the workflow marks none. */
export function applySteps(graph: PromptGraph, steps?: number, marked?: string) {
  if (!steps) return
  const node = marked && graph[marked]
  if (node) node.inputs.steps = steps
  else for (const each of Object.values(graph)) if ('steps' in each.inputs) each.inputs.steps = steps
}

export function resizeTo(width: number, height: number): Adapt {
  return (graph, _markers, result) => {
    graph.cw_size = { class_type: 'ImageScale', inputs: { image: graph[result].inputs.images, upscale_method: 'lanczos', width, height, crop: 'disabled' } }
    graph[result].inputs.images = ['cw_size', 0]
  }
}

export function resizeVideoTo(width: number, height: number): Adapt {
  return (graph, markers, result) => {
    if (Array.isArray(graph[result].inputs.images)) return resizeTo(width, height)(graph, markers, result)
    Object.assign(graph, {
      cw_v1: { class_type: 'GetVideoComponents', inputs: { video: graph[result].inputs.video } },
      cw_v2: { class_type: 'ImageScale', inputs: { image: ['cw_v1', 0], upscale_method: 'lanczos', width, height, crop: 'disabled' } },
      cw_v3: { class_type: 'CreateVideo', inputs: { images: ['cw_v2', 0], audio: ['cw_v1', 1], fps: ['cw_v1', 2] } },
    })
    graph[result].inputs.video = ['cw_v3', 0]
  }
}

type Args = Record<string, unknown>

function featureOf(args: Args): CustomAction {
  const feature = CUSTOM_ACTIONS.find((a) => a.id === args.feature)?.id
  if (!feature) throw new Error(`feature must be one of ${CUSTOM_ACTIONS.map((a) => a.id).join(', ')}`)
  return feature
}

async function workflowOf(feature: CustomAction, args: Args): Promise<PromptGraph> {
  if (args.workflow != null) return typeof args.workflow === 'string' ? parseApiWorkflow(args.workflow) : asApiWorkflow(args.workflow)
  const graph = typeof args.file === 'string' && args.file ? await readCustomWorkflow(feature, args.file) : null
  if (!graph) throw new Error(args.file ? `no workflow ${JSON.stringify(args.file)} for ${feature}; see action list` : 'give workflow (API-format JSON) or file')
  return graph
}

export async function customWorkflowCommand(args: Args): Promise<object> {
  if (args.action === 'rules') return { rules: rulesText() }
  if (args.action === 'list') {
    const { tools } = useWorkflowConfig.getState()
    const own = await ownWorkflows(tools)
    return {
      tools: ROUTES.map((r) => describeRoute(r, own[r.id])).map(({ id, name, workflow, notes }) => ({ id, tool: name, workflow, ...(notes.length ? { notes } : {}) })),
      features: await Promise.all(CUSTOM_ACTIONS.map(async ({ id, required, optional }) => {
        const files = await listCustomWorkflows(id)
        return {
          id,
          use: asModel(id) ? 'model' : 'tool',
          required: required.map((m) => `@${m}`),
          optional: optional.map((m) => `@${m}`),
          files,
          ...(asModel(id) ? { models: files.map((f) => customId(id, f)) } : {}),
        }
      })),
    }
  }
  if (args.action === 'check') {
    const feature = featureOf(args)
    const { markers, errors, warnings } = checkWorkflow(await workflowOf(feature, args), feature)
    return { ok: !errors.length, errors, warnings, markers }
  }
  if (args.action === 'install') {
    if (typeof args.name !== 'string' || !args.name) throw new Error('give a short name for the workflow file')
    const feature = featureOf(args)
    const graph = await workflowOf(feature, args)
    const { errors, warnings } = checkWorkflow(graph, feature)
    if (errors.length) return { installed: false, errors, warnings }
    const file = await saveCustomWorkflow(feature, args.name, graph)
    const use = asModel(feature)
      ? { model: customId(feature, file), note: 'listed as an extra model next to the built-in ones; set a node\'s model to it (update_node) to use it' }
      : { tool: ownTool(feature), note: 'that tool runs it in place of its built-in workflow' }
    return { installed: true, file, ...use, warnings }
  }
  if (args.action === 'assign') {
    const tool = typeof args.tool === 'string' ? args.tool : ''
    const base = baseOf(tool)
    if (!base) throw new Error(`tool must be one of ${ROUTES.filter((r) => r.uses).map((r) => r.id).join(', ')}`)
    if (typeof args.file !== 'string' || !args.file) {
      await setToolWorkflow(tool, null)
      return { tool, file: null }
    }
    const { errors } = checkWorkflow(await workflowOf(base, { file: args.file }), base)
    if (errors.length) return { assigned: false, errors }
    await setToolWorkflow(tool, args.file)
    return { tool, file: args.file }
  }
  throw new Error('action must be rules, list, check, install or assign')
}
