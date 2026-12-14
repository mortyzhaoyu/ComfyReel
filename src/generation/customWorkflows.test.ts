import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { PromptGraph } from '../platform/comfy/api'
import { checkWorkflow, fillWorkflow, parseApiWorkflow } from './customMarkers'
import { rulesText } from './routes'
import { customGraph, customModel, customWorkflowCommand, deleteCustomWorkflow, listCustomWorkflows, resizeTo, useWorkflowConfig } from './customWorkflows'
import { buildGraph } from './generate'
import { modelsFor } from './models'
import { canvas, media, node } from '../__tests__/graph'

const T2I = (): PromptGraph => ({
  1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'x.safetensors' } },
  2: { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['1', 1] }, _meta: { title: 'Positive @Prompt' } },
  3: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 }, _meta: { title: '@size' } },
  4: { class_type: 'KSampler', inputs: { seed: 1, model: ['1', 0], positive: ['2', 0], latent_image: ['3', 0] } },
  5: { class_type: 'VAEDecode', inputs: { samples: ['4', 0], vae: ['1', 2] } },
  6: { class_type: 'SaveImage', inputs: { images: ['5', 0], filename_prefix: 'x' } },
})

const INFO = {
  TextEncodeQwenImageEditPlus: { input: { required: { clip: [], prompt: [] }, optional: { vae: [], image1: [], image2: [], image3: [] } } },
  VAEEncode: { input: { required: { pixels: [], vae: [] } } },
  ReferenceLatent: { input: { required: { conditioning: [] }, optional: { latent: [] } } },
}

const EDIT3 = (): PromptGraph => ({
  1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'x.safetensors' } },
  2: { class_type: 'LoadImage', inputs: { image: '' }, _meta: { title: '@image' } },
  3: { class_type: 'LoadImage', inputs: { image: '' }, _meta: { title: '@image2' } },
  4: { class_type: 'LoadImage', inputs: { image: '' }, _meta: { title: '@image3' } },
  5: { class_type: 'TextEncodeQwenImageEditPlus', inputs: { prompt: '', clip: ['1', 1], vae: ['1', 2], image1: ['2', 0], image2: ['3', 0], image3: ['4', 0] }, _meta: { title: '@prompt' } },
  6: { class_type: 'VAEEncode', inputs: { pixels: ['3', 0], vae: ['1', 2] } },
  7: { class_type: 'ReferenceLatent', inputs: { conditioning: ['5', 0], latent: ['6', 0] } },
  8: { class_type: 'VAEEncode', inputs: { pixels: ['2', 0], vae: ['1', 2] } },
  9: { class_type: 'KSampler', inputs: { seed: 1, model: ['1', 0], positive: ['7', 0], latent_image: ['8', 0] } },
  10: { class_type: 'VAEDecode', inputs: { samples: ['9', 0], vae: ['1', 2] } },
  11: { class_type: 'SaveImage', inputs: { images: ['10', 0], filename_prefix: 'x' } },
})

const files: Record<string, unknown> = {}

const setupFetch = globalThis.fetch

beforeEach(() => {
  for (const k of Object.keys(files)) delete files[k]
  useWorkflowConfig.setState({ files: {}, tools: {}, refSlots: {} })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = decodeURIComponent(String(url).split('?')[0])
    if (path.startsWith('/comfyreel/workflows/')) return setupFetch(url, init)
    if (path === '/api/object_info') return Response.json(INFO)
    const file = path.replace('/api/comfyreel/', '')
    if (file.startsWith('prefs/')) {
      if (init?.method === 'PUT') files[file] = JSON.parse(init.body as string).value
      return Response.json({ value: files[file] ?? null })
    }
    if (init?.method === 'PUT') {
      files[file] = JSON.parse(init.body as string)
      return Response.json({ file })
    }
    if (init?.method === 'DELETE') {
      delete files[file]
      return Response.json({ ok: true })
    }
    if (file.split('/').length === 2) return Response.json({ files: Object.keys(files).filter((f) => f.startsWith(`${file}/`)).map((f) => f.slice(file.length + 1)).sort() })
    return file in files ? Response.json(files[file]) : Response.json({ error: 'not found' }, { status: 404 })
  }))
})

describe('custom workflow markers', () => {
  it('reads case-insensitive markers among other title words and fills them', () => {
    const graph = T2I()
    const { markers, errors } = checkWorkflow(graph, 'generate')
    expect(errors).toEqual([])
    expect(markers).toMatchObject({ prompt: '2', size: '3' })
    fillWorkflow(graph, markers, { prompt: 'a fox', width: 1024, height: 576, count: 2 })
    expect(graph[2].inputs.text).toBe('a fox')
    expect(graph[3].inputs).toMatchObject({ width: 1024, height: 576, batch_size: 2 })
    expect(graph[4].inputs.seed).not.toBe(1)
  })

  it('reports missing markers, wrong loaders and UI-format files', () => {
    const graph = T2I()
    delete graph[3]._meta
    expect(checkWorkflow(graph, 'generate').errors).toHaveLength(1)
    graph[2]._meta = { title: '@image @prompt' }
    expect(checkWorkflow(graph, 'edit').errors).toHaveLength(1)
    expect(() => parseApiWorkflow('{"nodes": [], "links": []}')).toThrow('customWorkflows.notApiFormat')
    expect(rulesText()).toContain('@prompt')
  })
})

const UPSCALE = (): PromptGraph => ({
  1: { class_type: 'LoadImage', inputs: { image: 'x.png' }, _meta: { title: '@image' } },
  2: { class_type: 'ImageScaleBy', inputs: { image: ['1', 0], upscale_method: 'lanczos', scale_by: 2 } },
  3: { class_type: 'SaveImage', inputs: { images: ['2', 0], filename_prefix: 'x' } },
})

describe('custom workflow assignment', () => {
  it('lists every uploaded workflow of a generation feature as a model of its own', async () => {
    await customWorkflowCommand({ action: 'install', feature: 'generate', name: 'mine.api.json', workflow: T2I() })
    const other = T2I()
    other[1].inputs.ckpt_name = 'y.safetensors'
    const installed = await customWorkflowCommand({ action: 'install', feature: 'generate', name: 'other', workflow: other })
    expect(installed).toMatchObject({ installed: true, file: 'other.json', model: 'custom:generate:other' })
    expect(files['custom-workflows/generate/mine.json']).toEqual(T2I())
    const models = modelsFor('image')
    expect(models.map((m) => m.id)).toEqual(expect.arrayContaining(['qwen-image-2.1', 'z-image-turbo', 'custom:generate:mine', 'custom:generate:other']))
    expect(models.find((m) => m.id === 'custom:generate:mine')).toMatchObject({ label: 'mine', custom: 'generate' })
    const listed = await customWorkflowCommand({ action: 'list' }) as { features: { id: string; use: string; files: string[]; models?: string[] }[] }
    expect(listed.features.find((f) => f.id === 'generate')).toMatchObject({ use: 'model', files: ['mine.json', 'other.json'], models: ['custom:generate:mine', 'custom:generate:other'] })
    expect(listed.features.find((f) => f.id === 'cutout')).toEqual(expect.objectContaining({ use: 'tool', files: [] }))
    expect(listed.features.find((f) => f.id === 'cutout')).not.toHaveProperty('models')
    const builtIn = await buildGraph(canvas(node('image', { model: 'z-image-turbo', prompt: 'a fox' })))
    expect(Object.values(builtIn.graph).map((n) => n.class_type)).not.toContain('CheckpointLoaderSimple')
    const mine = await buildGraph(canvas(node('image', { model: 'custom:generate:mine', prompt: 'a fox' })))
    expect(mine.graph[2].inputs.text).toBe('a fox')
    expect(mine.graph[1].inputs.ckpt_name).toBe('x.safetensors')
    expect((await buildGraph(canvas(node('image', { model: 'custom:generate:other', prompt: 'a fox' })))).graph[1].inputs.ckpt_name).toBe('y.safetensors')
    await expect(buildGraph(canvas(node('image', { model: 'custom:generate:mine', prompt: 'x' }), [node('image', { outputs: [media('a.png')] }, 1)]))).rejects.toThrow('customWorkflows.takesNoImages')
    await deleteCustomWorkflow('generate', 'mine.json')
    expect(modelsFor('image').map((m) => m.id)).not.toContain('custom:generate:mine')
    expect(modelsFor('image').map((m) => m.id)).toContain('custom:generate:other')
    await expect(buildGraph(canvas(node('image', { model: 'custom:generate:mine', prompt: 'x' })))).rejects.toThrow('customWorkflows.gone')
    await expect(buildGraph(canvas(node('image', { model: 'custom:generate', prompt: 'x' })))).rejects.toThrow('customWorkflows.gone')
    await expect(buildGraph(canvas(node('video', { model: 'custom:video', prompt: 'x' })))).rejects.toThrow('customWorkflows.gone')
  })

  it('runs an uploaded tool workflow in its tool until another file or the built-in one is picked', async () => {
    expect(await customGraph('upscale', { image: 'a.png [input]' })).toBeNull()
    expect(await customWorkflowCommand({ action: 'install', feature: 'upscale', name: 'mine', workflow: UPSCALE() })).toMatchObject({ installed: true, file: 'mine.json', tool: 'upscale' })
    expect(files['prefs/tool-workflows']).toEqual({ upscale: 'mine.json' })
    const built = await customGraph('upscale', { image: 'a.png [input]' }, resizeTo(128, 64))
    expect(built?.result).toBe('3')
    expect(built?.graph[1].inputs.image).toBe('a.png [input]')
    expect(built?.graph[3].inputs.images).toEqual(['cw_size', 0])
    expect(await customWorkflowCommand({ action: 'assign', tool: 'upscale', file: '' })).toEqual({ tool: 'upscale', file: null })
    expect(await customGraph('upscale', { image: 'a.png [input]' })).toBeNull()
    await expect(customWorkflowCommand({ action: 'assign', feature: 'upscale', file: 'mine.json' })).rejects.toThrow('tool must be one of')
  })

  it('writes mentions as plain numbered references for a custom reference to video workflow', async () => {
    const graph: PromptGraph = {
      1: { class_type: 'PrimitiveStringMultiline', inputs: { value: '' }, _meta: { title: '@prompt' } },
      2: { class_type: 'LoadImage', inputs: { image: '' }, _meta: { title: '@image' } },
      3: { class_type: 'LoadImage', inputs: { image: '' }, _meta: { title: '@image2' } },
      4: { class_type: 'ImageBatch', inputs: { image1: ['2', 0], image2: ['3', 0] } },
      5: { class_type: 'CreateVideo', inputs: { images: ['4', 0], fps: 24 } },
      6: { class_type: 'SaveVideo', inputs: { video: ['5', 0], filename_prefix: 'x' }, _meta: { title: '@save' } },
    }
    await customWorkflowCommand({ action: 'install', feature: 'refVideo', name: 'mine', workflow: graph })
    expect(modelsFor('video').find((m) => m.id === 'custom:refVideo:mine')?.refs).toEqual({ image: 2, video: 0, audio: 0 })
    const target = node('video', { model: 'custom:refVideo:mine', prompt: 'put @cat next to @dog' })
    target.data.settings = { ...target.data.settings, mode: 'reference' } as typeof target.data.settings
    const built = await buildGraph(canvas(target, [node('image', { name: 'cat', outputs: [media('cat.png')] }, 1), node('image', { name: 'dog', outputs: [media('dog.png')] }, 2)]))
    expect(built.graph[1].inputs.value).toBe('put image 1 next to image 2')
  })

  it('fills a custom edit workflow with up to as many images as it has markers, in connection order', async () => {
    await customWorkflowCommand({ action: 'install', feature: 'edit', name: 'mine', workflow: EDIT3() })
    const video = EDIT3()
    delete video[4]
    delete video[5].inputs.image3
    video[11] = { class_type: 'SaveVideo', inputs: { video: ['10', 0], filename_prefix: 'x' } }
    await customWorkflowCommand({ action: 'install', feature: 'refVideo', name: 'mine', workflow: video })
    expect(modelsFor('image').find((m) => m.id === 'custom:edit:mine')?.refs).toEqual({ image: 3, video: 0, audio: 0 })
    expect(modelsFor('video').find((m) => m.id === 'custom:refVideo:mine')?.refs).toEqual({ image: 2, video: 0, audio: 0 })
    const images = ['a', 'b', 'c', 'd'].map((n, i) => node('image', { name: n, outputs: [media(`${n}.png`)] }, i + 1))
    const target = () => node('image', { model: 'custom:edit:mine', prompt: 'put @a on @c' })
    const { graph } = await buildGraph(canvas(target(), images.slice(0, 3)))
    expect([2, 3, 4].map((id) => graph[id].inputs.image)).toEqual(['a', 'b', 'c'].map((n) => `comfyreel/${n}.png [output]`))
    expect(graph[5].inputs.prompt).toBe('put image 1 on image 3')
    await expect(buildGraph(canvas(target(), images))).rejects.toThrow('customWorkflows.unusedInput')
  })

  it('removes the unfilled image markers of an edit workflow with the nodes that require them', async () => {
    await customWorkflowCommand({ action: 'install', feature: 'edit', name: 'mine', workflow: EDIT3() })
    const one = await customModel('custom:edit:mine', { image: 'a.png [input]', prompt: 'x' })
    expect(Object.keys(one.graph)).toEqual(['1', '2', '5', '7', '8', '9', '10', '11'])
    expect(one.graph[5].inputs).not.toHaveProperty('image2')
    expect(one.graph[5].inputs).not.toHaveProperty('image3')
    expect(one.graph[5].inputs.image1).toEqual(['2', 0])
    expect(one.graph[7].inputs).toEqual({ conditioning: ['5', 0] })
    const two = await customModel('custom:edit:mine', { image: 'a.png [input]', image2: 'b.png [input]', prompt: 'x' })
    expect(Object.keys(two.graph)).not.toContain('4')
    expect(two.graph[3].inputs.image).toBe('b.png [input]')
    expect(two.graph[7].inputs.latent).toEqual(['6', 0])
  })

  it('deletes a workflow and unpicks it', async () => {
    await customWorkflowCommand({ action: 'install', feature: 'upscale', name: 'mine', workflow: UPSCALE() })
    await deleteCustomWorkflow('upscale', 'mine.json')
    expect(files).toEqual({ 'prefs/tool-workflows': {} })
    expect(useWorkflowConfig.getState().tools).toEqual({})
    expect(useWorkflowConfig.getState().files.upscale).toEqual([])
    expect(await listCustomWorkflows('upscale')).toEqual([])
  })

  it('refuses a file an input cannot go into', async () => {
    files['custom-workflows/edit/mine.json'] = T2I()
    await expect(customModel('custom:edit:mine', { image: 'a.png [input]', prompt: 'x' })).rejects.toThrow('mine.json')
  })
})

describe('custom workflow output', () => {
  it('refuses a graph without an output node and warns about unknown markers', () => {
    const graph = T2I()
    for (const [id, n] of Object.entries(graph)) if (/Save|Preview/.test(n.class_type)) delete graph[id]
    expect(checkWorkflow(graph, 'generate').errors).toContain('customWorkflows.noOutputNode')
    const marked = T2I()
    marked[2]._meta = { title: '@prompt @colour' }
    expect(checkWorkflow(marked, 'generate').warnings).toEqual(['customWorkflows.unknownMarker'])
  })
})
