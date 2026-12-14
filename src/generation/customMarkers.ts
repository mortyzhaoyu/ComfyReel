import { titleTags, type PromptGraph } from '../platform/comfy/api'
import { t } from '../platform/i18n'
import { isRequiredInput } from '../actionkit/catalog'
import type { ObjectInfo } from '../actionkit/types'

export type CustomAction = 'generate' | 'edit' | 'cutout' | 'upscale' | 'erase' | 'angles' | 'outpaint' | 'layers' | 'vectorize' | 'video' | 'animate' | 'refVideo'
  | 'videoUpscale' | 'removeObject' | 'removeSubtitles' | 'applyEdit' | 'music' | 'sfx' | 'speech' | 'clone'
type SlotMarker = 'image' | 'image2' | 'image3' | 'image4' | 'image5' | 'image6' | 'image7' | 'image8' | 'image9' | 'video' | 'video2' | 'video3' | 'audio' | 'audio2' | 'audio3'
export type Marker = SlotMarker | 'mask' | 'last' | 'prompt' | 'lyrics' | 'size' | 'width' | 'height' | 'count' | 'seconds' | 'frames'
  | 'pad' | 'layers' | 'steps'
  | 'unet' | 'save'

export type CustomGroup = 'image' | 'tools' | 'video' | 'videoTools' | 'audio'

interface ActionSpec { id: CustomAction; group: CustomGroup; required: Marker[]; optional: Marker[]; needsImages?: boolean; needsFrames?: boolean; slots?: boolean; note: string }

export const CUSTOM_ACTIONS: ActionSpec[] = [
  {
    id: 'generate', group: 'image', required: ['prompt', 'size'], optional: ['count', 'steps', 'unet'],
    note: 'Text to image: picked as the model of an image node with no image connected. Transparent background and 4K are added after @save, so @save needs an images input. ' +
      'LoRAs picked on the node are chained after @unet, or after the loader at the top of the KSampler model chain when there is no @unet.',
  },
  {
    id: 'edit', group: 'image', required: ['image', 'prompt'], optional: ['image2', 'image3', 'image4', 'image5', 'image6', 'image7', 'image8', 'image9', 'size', 'count', 'steps', 'unet'], slots: true,
    note: 'Picked as the model of an image node with images connected. Takes up to nine images (@image, @image2 ... @image9), filled in the order they are connected; ' +
      'the workflow decides how many images a node can take. An image marker left without an image is removed from the graph together with its links and every node that needs it, ' +
      'so connect all loaders as if every slot were filled. An image with no marker is an error. ' +
      '@prompt receives the instruction, with connected images written as "image 1", "image 2". LoRAs picked on the node are chained after @unet as for generate.',
  },
  { id: 'cutout', group: 'tools', required: ['image'], optional: [], note: 'Background removal. The result should keep an alpha channel.' },
  {
    id: 'upscale', group: 'tools', required: ['image'], optional: [], needsImages: true,
    note: 'ComfyReel resizes the result to the factor the user picked, so @save needs an images input.',
  },
  { id: 'erase', group: 'tools', required: ['image', 'mask'], optional: [], note: 'Object removal with one result. @mask is the area to remove (white = remove).' },
  {
    id: 'angles', group: 'tools', required: ['image', 'prompt'], optional: [],
    note: 'Multiple angles. @prompt receives the camera words of the built-in camera-angle LoRA, e.g. "<qma> right side view eye-level shot medium shot", ' +
      'followed by the extra words the user typed.',
  },
  {
    id: 'outpaint', group: 'tools', required: ['image', 'pad'], optional: ['prompt', 'count'], needsImages: true,
    note: 'Expand the image. @pad receives the border to add in pixels and @prompt the words the user typed about the new area. ' +
      'Several results need @count. ComfyReel resizes the result to the resolution the user picked, so @save needs an images input.',
  },
  {
    id: 'layers', group: 'tools', required: ['image'], optional: ['prompt', 'layers'],
    note: 'Split into layers. @layers receives how many layers (2 to 4; without it the workflow keeps its own count) and @prompt a caption of the image. ' +
      '@save receives all layers as one image batch.',
  },
  { id: 'vectorize', group: 'tools', required: ['image'], optional: [], note: 'Turn the image into an editable SVG. The result must be an SVG file, e.g. from Save SVG.' },
  {
    id: 'video', group: 'video', required: ['prompt', 'size'], optional: ['seconds', 'unet'],
    note: 'Text to video: picked as the model of a video node; it runs in text mode. LoRAs picked on the node are chained after @unet as for generate.',
  },
  {
    id: 'animate', group: 'video', required: ['image', 'prompt'], optional: ['last', 'size', 'seconds', 'unet'],
    note: 'Image to video and first/last frame (the modes this model offers). @image is the first frame; in first/last frame mode @last receives the last frame, ' +
      'and a last frame given to a workflow with no @last is an error. LoRAs picked on the node are chained after @unet as for generate.',
  },
  {
    id: 'refVideo', group: 'video', required: ['prompt'], optional: ['image', 'image2', 'image3', 'image4', 'image5', 'image6', 'image7', 'image8', 'image9', 'video', 'video2', 'video3', 'audio', 'audio2', 'audio3', 'size', 'seconds', 'unet'], slots: true,
    note: 'Reference to video (the model offers the all-round, image, video and audio reference modes). Takes up to nine images (@image, @image2 ... @image9), ' +
      'three videos (@video, @video2, @video3) and three audios (@audio, @audio2, @audio3), filled in the order they are connected; the workflow decides how many references a node can take. ' +
      'A marker left without a reference is removed from the graph together with its links and every node that needs it, so connect all loaders as if every slot were filled. ' +
      'A reference with no marker is an error. ' +
      'LoRAs picked on the node are chained after @unet as for generate.',
  },
  {
    id: 'videoUpscale', group: 'video', required: ['video'], optional: [], needsFrames: true,
    note: 'ComfyReel resizes the result to the size the user picked, so @save needs a video or images input.',
  },
  {
    id: 'removeObject', group: 'videoTools', required: ['video', 'prompt'], optional: [],
    note: 'Remove an object from a video by name. @prompt receives "Remove <the object>.". Removing areas marked in the subject tool keeps the built-in workflow.',
  },
  {
    id: 'removeSubtitles', group: 'videoTools', required: ['video'], optional: [],
    note: 'Remove subtitles from a video in one job on the whole clip. With text areas marked by hand, the built-in workflow runs.',
  },
  {
    id: 'applyEdit', group: 'videoTools', required: ['video', 'image', 'prompt'], optional: ['mask', 'frames', 'seconds', 'size', 'width', 'height', 'unet'],
    needsFrames: true,
    note: 'Modify subject and video edit, the step that carries an edited frame through the clip. @video is the source clip and @image its reference frame ' +
      'after the edit (the first frame unless the user picked another). @mask, when the workflow has one, receives a mask video of the area to change in ' +
      'every frame (white = change; a Load Video node); a whole-clip edit without an area leaves it out, so a workflow ' +
      'with @mask then runs the built-in one. @prompt receives what the area looks like after the edit, in English, @frames the frame count and @seconds the ' +
      'length of the clip, @size the source size. ComfyReel fits the result to the source afterwards: cut or padded to its frame count, scaled to its size, ' +
      'pasted back through the faded mask and given the source sound, so @save needs a video or images input. It runs in one job on the whole clip.',
  },
  {
    id: 'music', group: 'audio', required: ['prompt'], optional: ['lyrics', 'seconds'],
    note: 'Music: an audio node model with the music settings (length, lyrics). @prompt receives the style. Empty lyrics are sent as [instrumental]; ' +
      'lyrics given to a workflow with no @lyrics are an error.',
  },
  { id: 'sfx', group: 'audio', required: ['prompt'], optional: ['seconds'], note: 'Sound effect: an audio node model with the sound-effect length settings.' },
  {
    id: 'speech', group: 'audio', required: ['prompt'], optional: [],
    note: 'Voiceover: an audio node model. @prompt receives the text to read. The workflow picks its own voice; pitch, effects and volume settings are not applied.',
  },
  {
    id: 'clone', group: 'audio', required: ['audio', 'prompt'], optional: [],
    note: 'Voice clone: an audio node model that needs a connected reference recording. @audio receives the reference recording and @prompt the text to read.',
  },
]

const MARKERS: { id: Marker; fill: string }[] = [
  { id: 'image', fill: 'Load Image (LoadImage or LoadImageMask): the input image' },
  { id: 'image2', fill: 'Load Image: a second image' },
  ...[3, 4, 5, 6, 7, 8, 9].map((n) => ({ id: `image${n}` as Marker, fill: `Load Image: image ${n} (edit, reference to video)` })),
  { id: 'mask', fill: 'LoadImageMask (channel is set to alpha) or LoadImage (use its MASK output): white = area to change; for applyEdit a Load Video that receives a mask video' },
  { id: 'last', fill: 'Load Image: the last frame of a video' },
  { id: 'video', fill: 'Load Video: the input video' },
  { id: 'video2', fill: 'Load Video: reference video 2 (reference to video)' },
  { id: 'video3', fill: 'Load Video: reference video 3 (reference to video)' },
  { id: 'audio', fill: 'Load Audio: the input recording' },
  { id: 'audio2', fill: 'Load Audio: reference audio 2 (reference to video)' },
  { id: 'audio3', fill: 'Load Audio: reference audio 3 (reference to video)' },
  { id: 'prompt', fill: 'a node holding the text as a widget, e.g. CLIPTextEncode (text), TextEncodeQwenImageEdit (prompt), String (Multiline) (value)' },
  { id: 'lyrics', fill: 'a node holding the lyrics as a widget (lyrics, value, text or string)' },
  { id: 'size', fill: 'a node with width and height widgets, e.g. EmptyLatentImage; its batch_size also gets the image count when there is no @count' },
  { id: 'width', fill: 'an Int node or any node with a width widget' },
  { id: 'height', fill: 'an Int node or any node with a height widget' },
  { id: 'count', fill: 'an Int node or a node with batch_size / amount: how many results' },
  { id: 'seconds', fill: 'an Int or Float node or a node with seconds / duration / max_duration: video or audio length in seconds (not frames)' },
  { id: 'frames', fill: 'an Int node or a node with length / frames / frame_count / num_frames: video length in frames' },
  { id: 'pad', fill: 'a node with left, top, right and bottom widgets, e.g. ImagePadForOutpaint: the border in pixels to add around the image' },
  { id: 'layers', fill: 'an Int node or a node with a layers widget: how many layers' },
  { id: 'steps', fill: 'a sampler with a steps widget, e.g. KSampler: the Steps picked on the node. Without @steps every node that takes steps gets the value' },
  { id: 'unet', fill: 'the node whose first output is the MODEL, e.g. Load Diffusion Model or Load Checkpoint: LoRAs picked on an image or video node are chained after it' },
  { id: 'save', fill: 'the output node (Save Image, Save Video, Save Audio, Preview Image...). Needed only when the workflow has more than one end node' },
]

const LOADERS = ['LoadImage', 'LoadImageMask']
export const SLOT_MARKERS: Record<'image' | 'video' | 'audio', SlotMarker[]> = {
  image: ['image', 'image2', 'image3', 'image4', 'image5', 'image6', 'image7', 'image8', 'image9'],
  video: ['video', 'video2', 'video3'],
  audio: ['audio', 'audio2', 'audio3'],
}
const IMAGE_MARKERS: Marker[] = [...SLOT_MARKERS.image, 'mask', 'last']
const TEXT_KEYS = ['text', 'prompt', 'value', 'string', 'tags', 'caption', 'style', 'target_text']
const LYRICS_KEYS = ['lyrics', 'value', 'text', 'string']
const NUMBER_KEYS: Partial<Record<Marker, string[]>> = {
  width: ['value', 'width'], height: ['value', 'height'], count: ['value', 'batch_size', 'amount'], seconds: ['value', 'seconds', 'duration', 'max_duration'],
  frames: ['value', 'length', 'frames', 'frame_count', 'num_frames'], layers: ['value', 'layers'], steps: ['value', 'steps'],
}
const PADS = ['left', 'top', 'right', 'bottom'] as const
const NO_LYRICS = '[instrumental]'

export type Markers = Partial<Record<Marker, string>>

const MODEL_FEATURES: CustomAction[] = ['generate', 'edit', 'video', 'animate', 'refVideo', 'music', 'sfx', 'speech', 'clone']

export const asModel = (action: CustomAction) => MODEL_FEATURES.includes(action)

export const specOf =(action: CustomAction) => CUSTOM_ACTIONS.find((a) => a.id === action)!
const label = (graph: PromptGraph, id: string) => `${id} (${graph[id].class_type})`

export function parseApiWorkflow(text: string): PromptGraph {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(t('customWorkflows.notJson'))
  }
  return asApiWorkflow(data)
}

export function asApiWorkflow(data: unknown): PromptGraph {
  if (!data || typeof data !== 'object' || Array.isArray(data) || 'nodes' in data) throw new Error(t('customWorkflows.notApiFormat'))
  const nodes = Object.values(data as Record<string, unknown>)
  if (!nodes.length || !nodes.every((n) => n && typeof n === 'object' && 'class_type' in n && 'inputs' in n)) throw new Error(t('customWorkflows.notApiFormat'))
  return data as PromptGraph
}

export function findMarkers(graph: PromptGraph): Markers {
  const found: Markers = {}
  for (const [id, node] of Object.entries(graph)) {
    for (const tag of titleTags(node)) {
      const marker = MARKERS.find((m) => tag === `@${m.id}`)?.id
      if (marker && !found[marker]) found[marker] = id
    }
  }
  return found
}

function sinkOf(graph: PromptGraph): string | null {
  const used = new Set<string>()
  for (const node of Object.values(graph)) for (const v of Object.values(node.inputs)) if (Array.isArray(v) && typeof v[0] === 'string') used.add(v[0])
  const sinks = Object.keys(graph).filter((id) => !used.has(id))
  return sinks.length === 1 ? sinks[0] : null
}

export const outputOf = (graph: PromptGraph, markers: Markers) => markers.save ?? sinkOf(graph)

/** A node ComfyUI keeps the result of: Save Image, Preview Image, Save Video, Video Combine, Save Audio and their kin. */
export const isOutputNode = (classType: string) => /save|preview|combine|output|export/i.test(classType)

function textKey(node: PromptGraph[string], names = TEXT_KEYS): string | null {
  const keys = Object.keys(node.inputs).filter((k) => typeof node.inputs[k] === 'string')
  return names.find((k) => keys.includes(k)) ?? (keys.length === 1 ? keys[0] : null)
}

export function setPrompt(node: PromptGraph[string], text: string) {
  node.inputs[textKey(node)!] = text
}

function numberKey(node: PromptGraph[string], marker: Marker): string | null {
  const keys = Object.keys(node.inputs).filter((k) => typeof node.inputs[k] === 'number')
  return (NUMBER_KEYS[marker] ?? []).find((k) => keys.includes(k)) ?? null
}

function fillProblem(graph: PromptGraph, id: string, marker: Marker): string | null {
  const node = graph[id]
  if (marker === 'mask' && node.class_type === 'LoadVideo') return null
  if (IMAGE_MARKERS.includes(marker)) return LOADERS.includes(node.class_type) ? null : t('customWorkflows.needsLoader', `@${marker}`, label(graph, id))
  if (marker.startsWith('video')) return node.class_type === 'LoadVideo' ? null : t('customWorkflows.needsVideoLoader', `@${marker}`, label(graph, id))
  if (marker.startsWith('audio')) return node.class_type === 'LoadAudio' ? null : t('customWorkflows.needsAudioLoader', `@${marker}`, label(graph, id))
  if (marker === 'prompt') return textKey(node) ? null : t('customWorkflows.noTextWidget', label(graph, id))
  if (marker === 'lyrics') return textKey(node, LYRICS_KEYS) ? null : t('customWorkflows.noTextWidget', label(graph, id))
  if (marker === 'size') return ['width', 'height'].every((k) => typeof node.inputs[k] === 'number') ? null : t('customWorkflows.noSizeWidgets', label(graph, id))
  if (marker === 'pad') return PADS.every((k) => typeof node.inputs[k] === 'number') ? null : t('customWorkflows.noPadWidgets', label(graph, id))
  if (marker === 'save' || marker === 'unet') return null
  return numberKey(node, marker) ? null : t('customWorkflows.noNumberWidget', `@${marker}`, label(graph, id))
}

export interface Check { markers: Markers; errors: string[]; warnings: string[] }

export function checkWorkflow(graph: PromptGraph, action: CustomAction): Check {
  const spec = specOf(action)
  const markers = findMarkers(graph)
  const errors: string[] = []
  const warnings: string[] = []
  const has = (m: Marker) => !!markers[m] || (m === 'size' && !!markers.width && !!markers.height)
  const missing = spec.required.filter((m) => !has(m))
  if (missing.length) errors.push(t('customWorkflows.missingMarkers', missing.map((m) => (m === 'size' ? '@size (or @width + @height)' : `@${m}`)).join(', ')))
  const titles = new Map<string, string[]>()
  for (const [id, node] of Object.entries(graph)) {
    for (const tag of titleTags(node)) titles.set(tag, [...(titles.get(tag) ?? []), id])
  }
  const sized = spec.required.includes('size') || spec.optional.includes('size')
  const usable: Marker[] = [...spec.required, ...spec.optional, 'save', ...(sized ? ['width', 'height'] as Marker[] : [])]
  for (const [title, ids] of titles) {
    const marker = MARKERS.find((m) => `@${m.id}` === title)?.id
    if (ids.length > 1) errors.push(t('customWorkflows.duplicateMarker', title, ids.join(', ')))
    if (!marker) warnings.push(t('customWorkflows.unknownMarker', title, ids[0]))
    else if (!usable.includes(marker)) warnings.push(t('customWorkflows.unusedMarker', title, t(`customWorkflows.action.${action}`)))
  }
  for (const [marker, id] of Object.entries(markers) as [Marker, string][]) {
    if (!usable.includes(marker)) continue
    const problem = fillProblem(graph, id, marker)
    if (problem) errors.push(problem)
  }
  const out = outputOf(graph, markers)
  // ComfyUI runs nothing without an output node, and a result is only read from one
  if (!Object.values(graph).some((n) => isOutputNode(n.class_type))) errors.push(t('customWorkflows.noOutputNode'))
  else if (!out) errors.push(t('customWorkflows.noOutput'))
  else if (spec.needsImages && !Array.isArray(graph[out].inputs.images)) errors.push(t('customWorkflows.outputNeedsImages', label(graph, out)))
  else if (spec.needsFrames && !Array.isArray(graph[out].inputs.images) && !Array.isArray(graph[out].inputs.video)) errors.push(t('customWorkflows.outputNeedsFrames', label(graph, out)))
  return { markers, errors, warnings }
}

export interface CustomValues extends Partial<Record<SlotMarker, string>> {
  mask?: string; last?: string
  prompt?: string; lyrics?: string; width?: number; height?: number; count?: number; seconds?: number; frames?: number; layers?: number
  pad?: Record<typeof PADS[number], number>
}

export function fillWorkflow(graph: PromptGraph, markers: Markers, values: CustomValues) {
  for (const [marker, id] of Object.entries(markers) as [Marker, string][]) {
    const value = marker === 'size' || marker === 'save' || marker === 'unet' || marker === 'steps' ? undefined : values[marker]
    if (value === undefined) continue
    const node = graph[id]
    if (typeof value === 'object') Object.assign(node.inputs, value)
    else if (node.class_type === 'LoadVideo' && (marker.startsWith('video') || marker === 'mask')) node.inputs.file = value
    else if (IMAGE_MARKERS.includes(marker)) {
      node.inputs.image = value
      if (node.class_type === 'LoadImageMask') node.inputs.channel = 'alpha'
    } else if (marker.startsWith('video')) node.inputs.file = value
    else if (marker.startsWith('audio')) node.inputs.audio = value
    else if (marker === 'lyrics') node.inputs[textKey(node, LYRICS_KEYS)!] = value || NO_LYRICS
    else node.inputs[marker === 'prompt' ? textKey(node)! : numberKey(node, marker)!] = value
  }
  if (markers.size && values.width && values.height) {
    const size = graph[markers.size].inputs
    Object.assign(size, { width: values.width, height: values.height })
    if (values.count && typeof size.batch_size === 'number' && !markers.count) size.batch_size = values.count
  }
  for (const node of Object.values(graph)) {
    for (const k of ['seed', 'noise_seed']) if (typeof node.inputs[k] === 'number') node.inputs[k] = Math.floor(Math.random() * 2 ** 31)
  }
}

const linksOf = (node: PromptGraph[string]) => Object.entries(node.inputs).filter((e): e is [string, [string, number]] => Array.isArray(e[1]) && typeof e[1][0] === 'string')

export const emptySlots = (markers: Markers, values: CustomValues) => Object.values(SLOT_MARKERS).flat().filter((m) => markers[m] && !values[m]).map((m) => markers[m]!)

function needsGone(node: PromptGraph[string], gone: Set<string>, info?: ObjectInfo): boolean {
  const links = linksOf(node)
  const known = info?.[node.class_type]
  if (!known) return links.length > 0 && links.every(([, [from]]) => gone.has(from))
  return links.some(([k, [from]]) => gone.has(from) && isRequiredInput(known, k))
}

export function dropEmptySlots(graph: PromptGraph, markers: Markers, values: CustomValues, info?: ObjectInfo) {
  const gone = new Set(emptySlots(markers, values))
  const root = outputOf(graph, markers)
  for (let grew = gone.size > 0; grew;) {
    grew = false
    for (const [id, node] of Object.entries(graph)) {
      if (id !== root && !gone.has(id) && needsGone(node, gone, info)) {
        gone.add(id)
        grew = true
      }
    }
  }
  for (const id of gone) delete graph[id]
  for (const node of Object.values(graph)) for (const [k, [from]] of linksOf(node)) if (gone.has(from)) delete node.inputs[k]
}

export function markerRules(): string {
  const markers = MARKERS.map((m) => `- @${m.id}: ${m.fill}`).join('\n')
  const usage = (a: ActionSpec) => (asModel(a.id) ? `model custom:${a.id}:<name>` : 'tool, replaces the built-in workflow')
  const optional = (a: ActionSpec) => (a.optional.length ? `; optional ${a.optional.map((m) => `@${m}`).join(', ')}` : '')
  const line = (a: ActionSpec) => `- ${a.id} (${usage(a)}): needs ${a.required.map((m) => `@${m}`).join(', ')}${optional(a)}. ${a.note}`
  return [
    'Connect a user\'s own ComfyUI workflow to a ComfyReel feature. ComfyReel finds the nodes to fill by their title (_meta.title in API format), ' +
      'so the job is to title the right nodes and install the workflow.',
    'Steps:\n1. The workflow must be API format (File > Export (API) in ComfyUI): an object of node id -> {class_type, inputs, _meta}. ' +
      'A UI-format file (with "nodes" and "links") cannot be used; ask the user to export it as API.\n' +
      '2. Pick the feature and set _meta.title of the nodes listed for it below. Titles are case-insensitive. Each marker goes on exactly one node; ' +
      'a node that receives several values carries several markers separated by spaces, e.g. "@prompt @size". Other words in the title are ignored, so "Positive @prompt" works. ' +
      'Only change _meta.title and, when a value has no node to receive it, add the smallest node that can. Do not change the user\'s models or settings.\n' +
      '3. Call custom_workflow with action check, the workflow and the feature; fix every error it reports.\n' +
      '4. Call custom_workflow with action install, a short name, the workflow and the feature. It saves the workflow under that name ' +
      'for that feature. There is no delete: the user deletes workflows in Custom workflows… in the logo menu.\n' +
      '5. Features marked "model" list every installed workflow as an extra model, id custom:<feature>:<name> (the file name without .json), ' +
      'next to the built-in models of that node kind; a node uses one once its model is set to that id (update_node model). ' +
      'A tool feature\'s tool runs the workflow installed last in place of its built-in one; assign with that tool and another file or "" changes it. ' +
      'Tell the user where it appears.',
    `Markers (the node title is @ plus the name):\n${markers}`,
    `Features:\n${CUSTOM_ACTIONS.map(line).join('\n')}`,
    'ComfyReel randomizes every seed and noise_seed input on each run, so seeds need no marker. Model file names must be the ones the machine that runs the job lists. ' +
      'The workflows ComfyReel ships (custom_nodes/ComfyReel/workflows/*.api.json) carry the same kind of titles and are good examples; other @ names in them (besides @unet) are internal.',
  ].join('\n\n')
}
