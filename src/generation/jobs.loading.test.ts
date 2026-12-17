import { describe, expect, it, vi } from 'vitest'

import { canvas, node } from '../__tests__/graph'
import { defaultSettings } from './settings'
import { isModelLoader, weightUsers } from './weights'

const handlers = new Map<string, (data: unknown) => void>()
const graphs: Record<string, Record<string, { class_type: string }>> = {}

vi.mock('../platform/comfy/ws', () => ({
  PREVIEW: 'b_preview',
  onComfyEvent: (type: string, handler: (data: unknown) => void) => { handlers.set(type, handler); return () => handlers.delete(type) },
}))
vi.mock('../platform/comfy/queue', () => ({
  queuePrompt: vi.fn<(graph: Record<string, { class_type: string }>) => Promise<string>>(async (graph) => { graphs.p1 = graph; return 'p1' }),
  interrupt: vi.fn<() => Promise<void>>(async () => {}),
  waitForFiles: vi.fn<(id: string, node: string, watch: (q: { running: string[]; pending: string[] }) => boolean) => Promise<string[]>>((id, _node, watch) => {
    watch({ running: [id], pending: [] })
    return new Promise(() => {})
  }),
  targetHosts: () => ['local'],
}))

const { run, startJobs, useExecuting, useLoadingModels } = await import('./jobs')

const settle = () => new Promise((r) => setTimeout(r, 0))
const idOf = (graph: Record<string, { class_type: string }>, type: string) => Object.keys(graph).find((k) => graph[k].class_type === type)!

describe('running job labels', () => {
  it('finds the nodes that load weights when they start', () => {
    const users = weightUsers({
      u: { class_type: 'UNETLoader', inputs: {} }, c: { class_type: 'CLIPLoader', inputs: {} }, v: { class_type: 'VAELoader', inputs: {} },
      t: { class_type: 'CLIPTextEncode', inputs: { clip: ['c', 0] } }, k: { class_type: 'KSampler', inputs: { model: ['u', 0] } },
      g: { class_type: 'BasicGuider', inputs: { model: ['l', 0] } }, l: { class_type: 'LoraLoaderModelOnly', inputs: { model: ['u', 0] } },
      s: { class_type: 'SamplerCustomAdvanced', inputs: { guider: ['g', 0] } }, d: { class_type: 'VAEDecode', inputs: { vae: ['v', 0] } },
    })
    expect([...users].sort()).toEqual(['g', 'k', 's', 't'])
  })

  it('tells model loaders from media loaders', () => {
    for (const c of ['UNETLoader', 'CLIPLoader', 'VAELoader', 'CheckpointLoaderSimple', 'LoraLoaderModelOnly', 'UpscaleModelLoader']) expect(isModelLoader(c)).toBe(true)
    for (const c of ['LoadImage', 'LoadImageMask', 'LoadVideo', 'LoadAudio', 'KSampler']) expect(isModelLoader(c)).toBe(false)
  })

  it('says the job is loading models while ComfyUI runs a loader, also after a reconnect', async () => {
    const stop = startJobs([])
    const image = canvas(node('image', { model: 'z-image-turbo', prompt: 'a cat', settings: defaultSettings('image') }))
    await run(image.id)
    await settle()
    const g = graphs.p1
    const executing = handlers.get('executing')!
    executing({ prompt_id: 'p1', node: idOf(g, 'UNETLoader') })
    expect(useLoadingModels.getState().p1).toBe(true)
    expect(useExecuting.getState().p1).toBeUndefined()
    executing({ prompt_id: 'p1', node: idOf(g, 'EmptySD3LatentImage') })
    expect(useLoadingModels.getState().p1).toBeUndefined()
    expect(useExecuting.getState().p1).toBe(true)
    executing({ node: idOf(g, 'VAELoader') })
    expect(useLoadingModels.getState().p1).toBe(true)
    handlers.get('progress_state')!({ prompt_id: 'p1', nodes: { [idOf(g, 'EmptySD3LatentImage')]: { state: 'running', value: 0 } } })
    expect(useLoadingModels.getState().p1).toBeUndefined()
    stop()
  })

  it('says the job is loading models while a sampler or text encoder waits for its first progress tick', async () => {
    const stop = startJobs([])
    const image = canvas(node('image', { model: 'z-image-turbo', prompt: 'a cat', settings: defaultSettings('image') }))
    await run(image.id)
    await settle()
    const g = graphs.p1
    const executing = handlers.get('executing')!
    executing({ prompt_id: 'p1', node: idOf(g, 'CLIPTextEncode') })
    expect(useLoadingModels.getState().p1).toBe(true)
    executing({ prompt_id: 'p1', node: idOf(g, 'KSampler') })
    expect(useLoadingModels.getState().p1).toBe(true)
    handlers.get('progress_state')!({ prompt_id: 'p1', nodes: { [idOf(g, 'KSampler')]: { state: 'running', value: 0 } } })
    expect(useLoadingModels.getState().p1).toBe(true)
    handlers.get('progress')!({ prompt_id: 'p1', node: idOf(g, 'KSampler'), value: 1, max: 8 })
    expect(useLoadingModels.getState().p1).toBeUndefined()
    executing({ prompt_id: 'p1', node: idOf(g, 'VAEDecode') })
    expect(useLoadingModels.getState().p1).toBeUndefined()
    stop()
  })
})
