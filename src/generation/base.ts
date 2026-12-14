import { annotated } from '../platform/comfy/api'
import { setPrompt } from './customMarkers'
import { fanOut, samplerOf, type Link, type Need } from './customNeeds'
import { resolveCustom, type Resolved } from './customWorkflows'
import type { Built } from './ops'
import { editGraph, i2vGraph, t2iGraph } from './workflows'

/** A graph built on a base workflow: the user's custom one for that feature when it fits, else the built-in one. */
export interface Based extends Built {
  custom: string | null
  /** The base workflow's own nodes, before a tool adds its steps. */
  inner: string[]
  /** Loader of the input image (or first frame). */
  image: string | null
  /** Loaders of the reference images, in order. */
  refs: string[]
  /** KSampler whose VAEDecode feeds the result, when there is one. */
  sampler: string | null
  /** The finished video, for video bases. */
  video?: Link
}

/** `tool` is the route id of the calling tool, so a workflow of its own can run in place of the base one. */
interface EditBase { image: string; prompt: string; refs?: string[]; size?: [number, number]; count?: number; variants?: string[]; needs?: Need[]; tool?: string }

const sizeOf = (size?: [number, number]) => (size ? { width: size[0], height: size[1] } : {})

function customBased({ graph, markers, result, file }: Resolved, count: number, texts: string[]): Based {
  if (texts.length > 1) fanOut(graph, markers.prompt!, result, texts, setPrompt)
  else if (count > 1 && !markers.count) {
    const size = markers.size ? graph[markers.size].inputs : null
    if (size && typeof size.batch_size === 'number') size.batch_size = count
    else fanOut(graph, markers.prompt!, result, Array<string>(count).fill(texts[0]), setPrompt)
  }
  const video = graph[result].inputs.video as Link | undefined
  const refs = markers.image2 && graph[markers.image2] ? [markers.image2] : []
  return { graph, result, custom: file, inner: Object.keys(graph), image: markers.image ?? null, refs, sampler: samplerOf(graph, result), video }
}

const countNeeds = (count: number, variants: string[]): Need[] => (variants.length > 1 ? ['fanout'] : count > 1 ? ['batch'] : [])

/** Image edit on the Qwen edit workflow or the custom "edit" workflow. The custom one takes at most one reference (@image2). */
export async function editBase({ image, prompt, refs = [], size, count = 1, variants = [], needs = [], tool }: EditBase): Promise<Based> {
  const text = variants[0] ?? prompt
  const values = { image: annotated(image), image2: refs[0] && annotated(refs[0]), prompt: text, ...sizeOf(size), count }
  const custom = refs.length < 2 ? await resolveCustom('edit', values, [...needs, ...(size ? ['size' as const] : []), ...countNeeds(count, variants)], tool) : null
  if (custom) return customBased(custom, count, variants.length ? variants : [text])
  const { graph: g, result, id } = await editGraph(image, text, refs, size, count)
  // Qwen sizes its latent near one megapixel in steps of 32: bring the edit back to the picture's own size
  if (!size) {
    g.sz1 = { class_type: 'GetImageSize', inputs: { image: [id.image, 0] } }
    g.sz2 = { class_type: 'ImageScale', inputs: { image: g[result].inputs.images, upscale_method: 'lanczos', width: ['sz1', 0], height: ['sz1', 1], crop: 'disabled' } }
    g[result].inputs.images = ['sz2', 0]
  }
  if (variants.length > 1) fanOut(g, id.prompt, result, variants, (n, v) => { n.inputs.prompt = v })
  else if (count > 1 && !size) {
    g.c1 = { class_type: 'RepeatLatentBatch', inputs: { samples: g[id.sampler].inputs.latent_image, amount: count } }
    g[id.sampler].inputs.latent_image = ['c1', 0]
  }
  return { graph: g, result, custom: null, inner: Object.keys(g), image: id.image, refs: refs.map((_, i) => `r${i}`), sampler: id.sampler }
}

/** Text to image on Qwen Image or the custom "generate" workflow. */
export async function t2iBase({ prompt, size, count = 1, needs = [], tool }: { prompt: string; size: [number, number]; count?: number; needs?: Need[]; tool?: string }): Promise<Based> {
  const custom = await resolveCustom('generate', { prompt, ...sizeOf(size), count }, [...needs, ...countNeeds(count, [])], tool)
  if (custom) return customBased(custom, count, [prompt])
  const { graph, result, id } = await t2iGraph(prompt, size, count)
  return { graph, result, custom: null, inner: Object.keys(graph), image: null, refs: [], sampler: id.sampler }
}

interface I2vBase { first: string; last: string | null; prompt: string; size: [number, number]; seconds: number; needs?: Need[]; tool?: string }

/** Image to video (first and last frame) on MiniMax H3 or the custom "animate" workflow. */
export async function i2vBase({ first, last, prompt, size, seconds, needs = [], tool }: I2vBase): Promise<Based> {
  const values = { image: annotated(first), last: last ? annotated(last) : undefined, prompt, ...sizeOf(size), seconds }
  const custom = await resolveCustom('animate', values, needs, tool)
  if (custom) return customBased(custom, 1, [prompt])
  const { graph, result, id } = await i2vGraph(first, last, prompt, size, seconds)
  return { graph, result, custom: null, inner: Object.keys(graph), image: id.image, refs: [], sampler: null, video: [id.video, 0] }
}
