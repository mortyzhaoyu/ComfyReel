import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { normalizeIo } from '../actionkit/io'
import { createAction } from '../actionkit/rebind'
import type { ActionDef, PromptGraph } from '../actionkit/types'
import { OBJECT_INFO } from './fixtures/defs'
import { maskInput } from './mask'
import { reloadObjectInfo } from './objectInfo'
import { actionBuilt, fill, missingOf, type Sources } from './run'

const original = vi.mocked(fetch).getMockImplementation()

beforeEach(() => {
  vi.mocked(fetch).mockImplementation(async (input) => {
    const path = new URL(input instanceof Request ? input.url : input, location.origin).pathname
    return path === '/api/object_info' ? Response.json(OBJECT_INFO) : new Response('', { status: 404 })
  })
  void reloadObjectInfo().catch(() => {})
})
afterEach(() => vi.mocked(fetch).mockImplementation(original!))

const view = (name: string, type = 'output') => `/api/view?filename=${name}&subfolder=comfyreel&type=${type}`
const src = (images: string[]): Sources => ({ media: { image: images }, bound: {}, texts: [], prompt: '' })
const PAINTED = { file: view('mask.png', 'input'), strokes: [{ pts: [[1, 1], [9, 9]] as [number, number][], width: 4 }] }

function inpaint(loader: 'LoadImage' | 'LoadImageMask', mask: object = { role: 'mask' }): ActionDef {
  const maskOut = loader === 'LoadImage' ? ['2', 1] : ['2', 0]
  const workflow: PromptGraph = {
    1: { class_type: 'LoadImage', inputs: { image: 'photo.png' } },
    2: { class_type: loader, inputs: loader === 'LoadImage' ? { image: 'mask.png' } : { image: 'mask.png', channel: 'red' } },
    4: { class_type: 'ImageCompositeMasked', inputs: { destination: ['1', 0], source: ['1', 0], x: 0, y: 0, resize_source: false, mask: maskOut } },
    5: { class_type: 'SaveImage', inputs: { images: ['4', 0], filename_prefix: 'out' } },
  }
  return createAction({
    id: `inpaint-${loader}`, name: 'Inpaint', workflow,
    io: normalizeIo({
      inputs: [
        { node: '1', input: 'image', kind: 'image', label: 'Picture' },
        { node: '2', input: 'image', kind: 'image', label: 'Mask', ...mask },
      ],
      outputs: [{ node: '5', kind: 'image', label: 'Result' }],
    }),
  })
}

describe('the paintable mask of an action', () => {
  it('is the mask input painted over the main image input', () => {
    expect(maskInput(inpaint('LoadImageMask'))?.label).toBe('Mask')
    expect(maskInput(inpaint('LoadImageMask', {}))).toBeUndefined()
  })

  it('needs a main image input to paint over', () => {
    const def = inpaint('LoadImage')
    const alone = { ...def, io: { ...def.io, inputs: def.io.inputs.filter((it) => it.label === 'Mask') } }
    expect(maskInput(alone)).toBeUndefined()
  })
})

describe('running an action with a painted mask', () => {
  it('reads the alpha channel of a Load Image (as Mask) node', async () => {
    const def = inpaint('LoadImageMask')
    const built = await actionBuilt(def, { [maskInput(def)!.key]: PAINTED }, src([view('a.png')]))
    expect(built.graph['1'].inputs.image).toBe('comfyreel/a.png [output]')
    expect(built.graph['2'].inputs).toEqual({ image: 'comfyreel/mask.png [input]', channel: 'alpha' })
  })

  it('loads the painted file into a Load Image node whose MASK output is wired', async () => {
    const def = inpaint('LoadImage')
    const built = await actionBuilt(def, { [maskInput(def)!.key]: PAINTED }, src([view('a.png')]))
    expect(built.graph['2'].inputs).toEqual({ image: 'comfyreel/mask.png [input]' })
    expect(built.graph['4'].inputs.mask).toEqual(['2', 1])
  })

  it('takes the painted mask over a connected image, which then stays unused', () => {
    const def = inpaint('LoadImageMask')
    const key = maskInput(def)!.key
    const values = fill(def, { [key]: PAINTED }, src([view('a.png'), view('b.png')]))
    expect(values[key]).toBe(PAINTED.file)
    expect(values[def.io.inputs[0].key]).toBe(view('a.png'))
  })

  it('uses a connected image as the mask when nothing is painted, with the channel the workflow chose', async () => {
    const def = inpaint('LoadImageMask')
    const built = await actionBuilt(def, {}, src([view('a.png'), view('b.png')]))
    expect(built.graph['2'].inputs).toEqual({ image: 'comfyreel/b.png [output]', channel: 'red' })
  })

  it('reports a required mask that is neither painted nor connected as missing', async () => {
    const def = inpaint('LoadImage')
    expect(missingOf(def, fill(def, {}, src([view('a.png')]))).map((it) => it.label)).toEqual(['Mask'])
    await expect(actionBuilt(def, {}, src([view('a.png')]))).rejects.toThrow('actions.missing')
  })
})
