import type { PromptGraph } from '../platform/comfy/api'

/** Loader nodes that read model weights, as opposed to LoadImage / LoadVideo / LoadAudio. */
export const isModelLoader = (classType: string) => /Loader|Load(Checkpoint|Diffusion|Model)/.test(classType) && !/^Load(Image|Video|Audio)/.test(classType)

const isLinkTo = (v: unknown, ids: Set<string>) => Array.isArray(v) && typeof v[0] === 'string' && ids.has(v[0])

/** Nodes that load a model's weights when they start: samplers and text encoders fed by a model loader (VAE loads are quick and left out). */
export function weightUsers(graph: PromptGraph): Set<string> {
  const heavy = new Set(Object.keys(graph).filter((k) => isModelLoader(graph[k].class_type) && !/VAE/.test(graph[k].class_type)))
  return new Set(Object.keys(graph).filter((k) => !heavy.has(k) && ((/Sampler/.test(graph[k].class_type) && ('guider' in graph[k].inputs || 'model' in graph[k].inputs))
    || Object.values(graph[k].inputs).some((v) => isLinkTo(v, heavy)))))
}
