import { beforeEach, describe, expect, it, vi } from 'vitest'

import { classes, expectWired, media, named, node } from '../__tests__/graph'
import type { PromptGraph } from '../platform/comfy/api'
import type { Inputs } from './generate'
import { opGraph, type Op } from '../tools/ops'
import { checkWorkflow, fillWorkflow, type CustomAction } from './customMarkers'
import { missingNeeds } from './customNeeds'
import { customWorkflowCommand, resolveCustom, useWorkflowConfig } from './customWorkflows'
import { editBase, t2iBase } from './base'
import { describeRoute, ROUTES, routeStatus, rulesText } from './routes'
import { completeViews } from '../library/subjectViews'
import { useToolPrompts } from './toolPrompts'
import { scenePrompt } from './scenes'
import { titleMotionGraph } from '../opening/opening'

vi.mock('../tools/video/findTarget', () => ({ findTarget: async () => [[0.1, 0.2, 0.3, 0.4]] }))
const queued: PromptGraph[] = []
vi.mock('../platform/comfy/queue', () => ({
  queuePrompt: async (graph: PromptGraph) => {
    queued.push(graph)
    return 'prompt'
  },
  waitForFiles: async () => ['/api/view?filename=a.png&subfolder=comfyreel&type=output', '/api/view?filename=b.png&subfolder=comfyreel&type=output'],
}))

const IMAGE = media('a.png', 1024, 768)
const VIDEO = media('a.mp4', 1280, 720, 6)
const MASK = media('mask.png', 1024, 768)

type Graph = () => PromptGraph

const EDIT: Graph = () => ({
  1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'x.safetensors' } },
  2: { class_type: 'LoadImage', inputs: { image: 'x.png' }, _meta: { title: '@image' } },
  3: { class_type: 'VAEEncode', inputs: { pixels: ['2', 0], vae: ['1', 2] } },
  4: { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['1', 1] }, _meta: { title: '@prompt' } },
  5: { class_type: 'KSampler', inputs: { seed: 1, model: ['1', 0], positive: ['4', 0], latent_image: ['3', 0] } },
  6: { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
  7: { class_type: 'SaveImage', inputs: { images: ['6', 0], filename_prefix: 'x' }, _meta: { title: '@save' } },
})

const withSize = (g: PromptGraph) => {
  g[8] = { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 }, _meta: { title: '@size' } }
  g[5].inputs.latent_image = ['8', 0]
  return g
}

const withRef = (g: PromptGraph) => {
  g[9] = { class_type: 'LoadImage', inputs: { image: 'y.png' }, _meta: { title: '@image2' } }
  g[10] = { class_type: 'ImageStitch', inputs: { image1: ['2', 0], image2: ['9', 0] } }
  g[3].inputs.pixels = ['10', 0]
  return g
}

const T2I: Graph = () => {
  const g = withSize(EDIT())
  delete g[2]
  delete g[3]
  return g
}

const ANIMATE: Graph = () => ({
  1: { class_type: 'LoadImage', inputs: { image: 'x.png' }, _meta: { title: '@image' } },
  2: { class_type: 'PrimitiveStringMultiline', inputs: { value: '' }, _meta: { title: '@prompt' } },
  3: { class_type: 'PrimitiveFloat', inputs: { value: 5 }, _meta: { title: '@seconds' } },
  4: { class_type: 'MyI2V', inputs: { image: ['1', 0], prompt: ['2', 0], seconds: ['3', 0] } },
  5: { class_type: 'SaveVideo', inputs: { video: ['4', 0], filename_prefix: 'x' } },
})

const stored: Record<string, PromptGraph> = {}
const setupFetch = globalThis.fetch

function install(action: CustomAction, graph: PromptGraph, file = 'mine.json') {
  stored[`${action}/${file}`] = graph
  const picks = Object.fromEntries(ROUTES.filter((r) => r.uses === action).map((r) => [r.id, file]))
  useWorkflowConfig.setState((s) => ({ tools: { ...s.tools, ...picks } }))
}

beforeEach(() => {
  queued.length = 0
  for (const k of Object.keys(stored)) delete stored[k]
  useWorkflowConfig.setState({ files: {}, tools: {} })
  useToolPrompts.setState({ texts: {} })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = decodeURIComponent(String(url).split('?')[0])
    const key = path.replace('/api/comfyreel/custom-workflows/', '')
    if (key !== path) return key in stored ? Response.json(structuredClone(stored[key])) : Response.json({ files: [] })
    return setupFetch(url, init)
  }))
})

const inputs = (over: Partial<Inputs> = {}): Inputs => ({ prompt: '', images: [IMAGE], videos: [VIDEO], audios: [], names: { image: [], video: [], audio: [] }, ...over })
const build = (op: Op, over?: Partial<Inputs>, extra = 'more words') => opGraph(op, inputs(over), extra, node('image'))
const seeds = (g: PromptGraph) => Object.values(g).filter((n) => n.class_type === 'KSampler').map((n) => n.inputs.seed)

describe('tools on a base workflow', () => {
  it('use the built-in workflows while no custom one is set', async () => {
    const built = await editBase({ image: IMAGE, prompt: 'x' })
    expect(built.custom).toBeNull()
    expect(named(built.graph, 'prompt').class_type).toBe('TextEncodeQwenImage21')
  })

  it('run an edit tool on the custom edit workflow with its own prompt text', async () => {
    install('edit', EDIT())
    const { graph } = await build({ type: 'mockup', baked: media('baked.png') })
    expect(graph[4].inputs.text).toMatch(/^Make the printed design look naturally printed.*more words$/)
    expect(graph[2].inputs.image).toBe('comfyreel/baked.png [output]')
    expect(classes(graph)).not.toContain('TextEncodeQwenImage21')
  })

  it('composite a masked edit back onto the custom input image', async () => {
    install('edit', EDIT())
    const built = await build({ type: 'inpaint', mask: MASK, count: 3 })
    expectWired(built)
    const { graph: g } = built
    expect(g.m5.inputs.destination).toEqual(['c2', 0])
    expect(g.c2.inputs).toMatchObject({ image: ['2', 0], amount: 3 })
    expect(seeds(g)).toHaveLength(3)
    expect(new Set(seeds(g)).size).toBe(3)
    expect(g.m4.inputs.image).toEqual(['fb2', 0])
  })

  it('fall back to the built-in workflow when the custom one lacks a marker', async () => {
    install('edit', EDIT())
    const ref = await build({ type: 'inpaint', mask: MASK, refs: [media('r.png')] })
    expect(named(ref.graph, 'prompt').inputs['images.image_2']).toEqual(['r0', 0])
    const pano = await build({ type: 'panorama' })
    expect(classes(pano.graph)).toContain('TextEncodeQwenImage21')
  })

  it('use @size and the KSampler of the custom workflow for the panorama seam fix', async () => {
    install('edit', withSize(EDIT()))
    install('generate', T2I())
    for (const over of [{}, { images: [] }]) {
      const { graph: g } = await build({ type: 'panorama' }, over)
      expect(g[8].inputs).toMatchObject({ width: 2048, height: 1024 })
      expect(g.se3.inputs).toMatchObject({ model: ['1', 0], positive: ['4', 0], denoise: 0.8 })
      expect(g[7].inputs.images).toEqual(['suc', 0])
    }
  })

  it('feed the blurred relight reference into the custom @image2', async () => {
    install('edit', withRef(EDIT()))
    const { graph: g } = await build({ type: 'relight', ref: media('ref.png') })
    expect(g[9].inputs.image).toBe('comfyreel/ref.png [output]')
    expect(g.rl1.inputs.image).toEqual(['9', 0])
    expect(g[10].inputs.image2).toEqual(['rl2', 0])
  })

  it('run on an edit workflow with more image markers than they fill, without the unfilled ones', async () => {
    const g = withRef(EDIT())
    g[11] = { class_type: 'LoadImage', inputs: { image: 'z.png' }, _meta: { title: '@image3' } }
    g[12] = { class_type: 'ImageStitch', inputs: { image1: ['10', 0], image2: ['11', 0] } }
    g[3].inputs.pixels = ['12', 0]
    install('edit', g)
    const ref = await build({ type: 'relight', ref: media('ref.png') })
    expect(ref.graph).not.toHaveProperty('11')
    expect(ref.graph[12].inputs).not.toHaveProperty('image2')
    expect(ref.graph.rl1.inputs.image).toEqual(['9', 0])
    const plain = await build({ type: 'relight' })
    expect(classes(plain.graph)).not.toContain('TextEncodeQwenImage21')
    expect(Object.keys(plain.graph)).not.toContain('9')
    expect(Object.keys(plain.graph)).not.toContain('11')
    expect(plain.graph[10].inputs).toEqual({ image1: ['2', 0] })
    expect(plain.graph[3].inputs.pixels).toEqual(['12', 0])
    const based = await editBase({ image: IMAGE, prompt: 'x', tool: 'relight' })
    expect(based.refs).toEqual([])
  })

  it('pre-fill a Qwen erase with LaMa in front of the custom model', async () => {
    install('edit', EDIT())
    const { graph: g } = await build({ type: 'erase', mask: MASK, count: 2 })
    expect(g[3].inputs.pixels).toEqual(['l2', 0])
    expect(g.l2.inputs.image).toEqual(['2', 0])
    expect(g.c2.inputs.image).toEqual(['2', 0])
  })

  it('batch through @size instead of copying the branch', async () => {
    install('generate', T2I())
    const built = await t2iBase({ prompt: 'x', size: [640, 480], count: 4, tool: 'sceneText' })
    expect(built.graph[8].inputs.batch_size).toBe(4)
    expect(seeds(built.graph)).toHaveLength(1)
  })

  it('start the title motion on live footage only with @last', async () => {
    install('animate', ANIMATE())
    expect((await titleMotionGraph(IMAGE, null)).graph[4].class_type).toBe('MyI2V')
    expect(classes((await titleMotionGraph(IMAGE, null, media('first.png'))).graph)).toContain('MiniMaxH3ImageToVideo')
  })

  it('complete each subject view with its own prompt on the custom workflow', async () => {
    install('edit', EDIT())
    await completeViews(IMAGE, ['left view', 'back view'])
    const g = queued[0]
    expect(Object.values(g).filter((n) => n.class_type === 'CLIPTextEncode').map((n) => n.inputs.text)).toEqual(['left view', 'back view'])
    expect(g[7].inputs).toMatchObject({ images: ['fb1', 0], filename_prefix: 'comfyreel/views' })
  })
})

describe('tools with their own custom action', () => {
  const OUTPAINT: Graph = () => ({
    ...EDIT(),
    11: { class_type: 'ImagePadForOutpaint', inputs: { left: 0, top: 0, right: 0, bottom: 0, feathering: 0, image: ['2', 0] }, _meta: { title: '@pad' } },
  })

  it('checks the markers of the new actions', () => {
    expect(checkWorkflow(EDIT(), 'outpaint').errors).toEqual(['customWorkflows.missingMarkers'])
    const bad = OUTPAINT()
    delete bad[11].inputs.bottom
    expect(checkWorkflow(bad, 'outpaint').errors).toEqual(['customWorkflows.noPadWidgets'])
    expect(checkWorkflow(OUTPAINT(), 'outpaint').errors).toEqual([])
    expect(checkWorkflow(EDIT(), 'angles').errors).toEqual([])
    expect(checkWorkflow(ANIMATE(), 'removeObject').errors).toEqual(['customWorkflows.missingMarkers'])
  })

  it('fills the outpaint border and the layer count', () => {
    const g = OUTPAINT()
    fillWorkflow(g, checkWorkflow(g, 'outpaint').markers, { pad: { left: 10, top: 0, right: 20, bottom: 5 } })
    expect(g[11].inputs).toMatchObject({ left: 10, right: 20, bottom: 5, feathering: 0 })
    const layers: PromptGraph = { 1: { class_type: 'EmptyQwenImageLayeredLatentImage', inputs: { layers: 2, batch_size: 1 }, _meta: { title: '@layers' } } }
    fillWorkflow(layers, checkWorkflow(layers, 'layers').markers, { layers: 4 })
    expect(layers[1].inputs).toMatchObject({ layers: 4, batch_size: 1 })
  })

  it('runs outpaint on the custom workflow, and the built-in one for several results without @count', async () => {
    install('outpaint', OUTPAINT())
    const one = await build({ type: 'outpaint', ratio: '16:9', resolution: '2K' })
    expect(one.graph[11].inputs).toMatchObject({ left: 170, right: 171 })
    expect(one.graph[7].inputs.images).toEqual(['o3', 0])
    const many = await build({ type: 'outpaint', ratio: '16:9', count: 2 })
    expect(named(many.graph, 'pad').class_type).toBe('ImagePadForOutpaint')
  })

  it('runs subtitle removal in one job unless text areas are marked', async () => {
    const VIDEO_GRAPH: PromptGraph = {
      1: { class_type: 'LoadVideo', inputs: { file: 'x.mp4' }, _meta: { title: '@video' } },
      2: { class_type: 'SaveVideo', inputs: { video: ['1', 0], filename_prefix: 'x' } },
    }
    install('removeSubtitles', VIDEO_GRAPH)
    expect((await build({ type: 'removeSubtitles' })).graph[1].inputs.file).toBe('comfyreel/a.mp4 [output]')
    expect((await build({ type: 'removeSubtitles', boxes: [[0, 600, 1280, 100]] })).chain?.kind).toBe('removeSubtitles')
  })

  it('runs vectorize on a custom workflow whose result is an SVG', async () => {
    const SVG: PromptGraph = {
      1: { class_type: 'LoadImage', inputs: { image: 'x.png' }, _meta: { title: '@image' } },
      2: { class_type: 'MyImageToSVG', inputs: { image: ['1', 0] } },
      3: { class_type: 'SaveSVGNode', inputs: { svg: ['2', 0], filename_prefix: 'x' } },
    }
    expect(checkWorkflow(SVG, 'vectorize').errors).toEqual([])
    expect(classes((await build({ type: 'vectorize' })).graph)).toContain('UnlimitedSVGImageToSVG')
    install('vectorize', SVG)
    const { graph, result } = await build({ type: 'vectorize' })
    expect(graph[1].inputs.image).toBe('comfyreel/a.png [output]')
    expect(result).toBe('3')
    expect(describeRoute(ROUTES.find((r) => r.id === 'vectorize')!, { file: 'mine.json', graph: SVG })).toMatchObject({ custom: true, workflow: 'customWorkflows.customName' })
  })

  it('needs no image for a video action but rejects a missing one when given', async () => {
    install('angles', EDIT())
    expect(await resolveCustom('angles', { prompt: 'x' })).toBeNull()
    expect((await resolveCustom('angles', { image: 'a.png [input]', prompt: 'x' }))?.graph[2].inputs.image).toBe('a.png [input]')
  })
})

describe('routes', () => {
  it('lists the built-in workflow while nothing is assigned', () => {
    const row = describeRoute(ROUTES.find((r) => r.id === 'panorama')!)
    expect(row).toMatchObject({ custom: false, workflow: 'customWorkflows.builtInName', notes: [] })
  })

  it('says why a tool falls back and which cases run built in', () => {
    const own = { file: 'mine.json', graph: EDIT() }
    const pano = ROUTES.find((r) => r.id === 'panorama')!
    expect(routeStatus(pano, own)).toEqual({ file: null, missing: ['size'], cases: [] })
    const inpaint = routeStatus(ROUTES.find((r) => r.id === 'inpaint')!, own)
    expect(inpaint).toEqual({ file: 'mine.json', missing: [], cases: [{ case: 'ref', missing: ['image2'] }, { case: 'refs', missing: [] }] })
    expect(describeRoute(ROUTES.find((r) => r.id === 'mockup')!, own)).toMatchObject({ custom: true, workflow: 'customWorkflows.customName' })
    expect(describeRoute(ROUTES.find((r) => r.id === 'longVideo')!, own).notes).toEqual(['customWorkflows.fixed.guides'])
  })

  it('checks the needs against the workflow', () => {
    const g = EDIT()
    const { markers } = checkWorkflow(g, 'edit')
    expect(missingNeeds(g, markers, ['sampler', 'batch', 'fanout', '!last', 'size', 'videoOut'])).toEqual(['size', 'videoOut'])
    g[7].inputs.images = ['2', 0]
    expect(missingNeeds(g, markers, ['sampler', 'batch', 'fanout'])).toEqual(['sampler', 'batch', 'fanout'])
  })

  it('describe the followers to agents and in the list action', async () => {
    expect(rulesText()).toContain('customWorkflows.tool.panorama')
    install('edit', EDIT())
    const listed = await customWorkflowCommand({ action: 'list' }) as { tools: { tool: string; workflow: string; notes?: string[] }[] }
    expect(listed.tools).toHaveLength(ROUTES.length)
    expect(listed.tools.find((r) => r.tool === 'customWorkflows.tool.panorama')).toMatchObject({ workflow: 'customWorkflows.builtInName', notes: ['customWorkflows.fallsBack'] })
  })
})

describe('the workflow picked for a tool', () => {
  const ownTool = (tool: string, file: string) => useWorkflowConfig.setState({ tools: { ...useWorkflowConfig.getState().tools, [tool]: file } })

  it('runs for that tool only, and nothing custom runs where no tool is named', async () => {
    install('edit', EDIT(), 'base.json')
    const own = EDIT()
    own[4].inputs.text = 'own'
    stored['edit/own.json'] = own
    ownTool('mockup', 'own.json')
    expect((await resolveCustom('edit', { image: 'a.png [input]', prompt: 'x' }, [], 'mockup'))?.file).toBe('own.json')
    expect((await resolveCustom('edit', { image: 'a.png [input]', prompt: 'x' }, [], 'text'))?.file).toBe('base.json')
    expect(await resolveCustom('edit', { image: 'a.png [input]', prompt: 'x' })).toBeNull()
  })

  it('runs with nothing picked for the other tools, and ignores one given for another feature', async () => {
    stored['edit/own.json'] = EDIT()
    ownTool('mockup', 'own.json')
    expect((await build({ type: 'mockup', baked: media('baked.png') })).graph[4].inputs.text).toMatch(/^Make the printed design/)
    expect(await resolveCustom('generate', { prompt: 'x', width: 64, height: 64 }, [], 'mockup')).toBeNull()
  })

  it('is checked only against its own needs', () => {
    const scene = ROUTES.find((r) => r.id === 'scene')!
    expect(routeStatus(scene, { file: 'base.json', graph: EDIT() })).toMatchObject({ file: null, missing: ['size'] })
    expect(routeStatus(scene, { file: 'own.json', graph: withSize(EDIT()) })).toMatchObject({ file: 'own.json', missing: [] })
    expect(describeRoute(scene, { file: 'own.json', graph: withSize(EDIT()) })).toMatchObject({ custom: true, workflow: 'customWorkflows.customName' })
  })
})

describe('tool prompts', () => {
  it('send the user version of a fixed prompt, and the built-in one again after a reset', async () => {
    install('edit', EDIT())
    useToolPrompts.setState({ texts: { mockup: 'My mockup words.' } })
    expect((await build({ type: 'mockup', baked: media('baked.png') })).graph[4].inputs.text).toBe('My mockup words. more words')
    useToolPrompts.setState({ texts: {} })
    expect((await build({ type: 'mockup', baked: media('baked.png') })).graph[4].inputs.text).toMatch(/^Make the printed design/)
  })

  it('fill the placeholders of a rewritten scene preset', () => {
    useToolPrompts.setState({ texts: { 'scene.storyboard': 'Board it. {p}', 'sceneText.storyboard': 'Board from text. {p}' } })
    expect(scenePrompt('storyboard', true, 'rain')).toBe('Board it. Additional request: rain')
    expect(scenePrompt('storyboard', false, '')).toBe('Board from text.')
  })

  it('ask for exactly three views in a row and for one single frame', () => {
    const face = scenePrompt('character_face_turnaround_3view', true, '')
    expect(face).toMatch(/exactly three panels side by side in one row/)
    expect(face).toMatch(/left panel front view, middle panel three-quarter view, right panel full side profile/)
    expect(scenePrompt('frame_prediction_plus_3s', true, '')).toMatch(/exactly ONE single full-frame image, not a sequence, not a grid, no panels/)
    expect(scenePrompt('frame_prediction_minus_5s', true, '')).toMatch(/exactly ONE single full-frame image/)
  })
})

describe('scene completion', () => {
  it('feeds transparent parts as neutral grey and saves an opaque result', async () => {
    const { graph: g, result } = await build({ type: 'scene', scene: 'scene_completion' })
    const loader = named(g, 'image')
    expect(g.op5.inputs).toMatchObject({ mask: ['op4', 0] })
    expect(g.op4.inputs.mask).toEqual([Object.keys(g).find((k) => g[k] === loader), 1])
    expect(named(g, 'prompt').inputs['images.image_1']).toEqual(['op5', 0])
    expect(g[result].inputs.images).toEqual(['op6', 0])
    expect(g.op6.class_type).toBe('SplitImageWithAlpha')
    expect(named(g, 'prompt').inputs.prompt).not.toMatch(/transparent/i)
  })
})

describe('mockup blend', () => {
  it('pastes the blended design back only inside the design area', async () => {
    const { graph: g, result } = await build({ type: 'mockup', baked: media('baked.png'), mask: MASK })
    expect(g.m1.inputs).toMatchObject({ image: 'comfyreel/mask.png [output]', channel: 'alpha' })
    expect(g[result].inputs.images).toEqual(['m5', 0])
  })
})

describe('edit results', () => {
  it('come back at the size of the source picture', async () => {
    const { graph: g, result } = await build({ type: 'replaceText', edits: [['OPEN', 'CLOSED']] })
    expect(g[result].inputs.images).toEqual(['sz2', 0])
    expect(g.sz1.inputs.image).toEqual([Object.keys(g).find((k) => g[k] === named(g, 'image')), 0])
    expect(g.sz2.inputs).toMatchObject({ width: ['sz1', 0], height: ['sz1', 1], crop: 'disabled' })
  })

  it('paste an inpainted patch back through a feathered mask', async () => {
    const { graph: g } = await build({ type: 'inpaint', mask: MASK })
    expect(g.m5.inputs.mask).toEqual(['m9', 0])
    expect(g.m9).toMatchObject({ class_type: 'MaskComposite', inputs: { destination: ['m8', 0], source: ['m1', 0], operation: 'add' } })
    expect(g.m7).toMatchObject({ class_type: 'ImageBlur', inputs: { image: ['m6', 0] } })
    expect(g.m6.inputs.mask).toEqual(['m2', 0])
  })
})
