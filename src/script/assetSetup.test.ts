import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { node } from '../__tests__/graph'
import { sizeFor } from '../canvas/layout'
import { useReel, type NodeOf } from '../canvas/store'
import { customId, useWorkflowConfig } from '../generation/customWorkflows'
import { rememberUse } from '../generation/lastUsed'
import { ratioOf } from '../generation/models'
import { assetBatch, prepareAssets, regenerateAsset, upstreamAsset } from './assetGen'
import { ASSET_RATIOS, assetModels, assetSetup } from './assetSetup'
import { assetRef, scriptFrom } from './script'

vi.mock('../generation/jobs', async (load) => ({ ...await load<typeof import('../generation/jobs')>(), run: vi.fn<() => Promise<void>>(async () => {}) }))
vi.mock('./scriptBatch', async (load) => ({ ...await load<typeof import('./scriptBatch')>(), whenIdle: vi.fn<() => Promise<void>>(async () => {}) }))

function host() {
  const script = scriptFrom({
    visual_style: 'noir',
    characters: [{ id: 'c1', name: 'Ann', description: 'red coat' }],
    scenes: [{ id: 's1', name: 'Kitchen', description: 'old kitchen' }],
    shots: [{ duration: 5, plot: 'x' }],
  })
  const n = { ...node('script', { script }), id: 'script-1', position: { x: 2000, y: 0 } } as NodeOf<'script'>
  useReel.setState({ nodes: [n], edges: [] })
  return n
}

const bound = (assetId: string) => useReel.getState().nodes.find((n) => n.data.scriptRef === assetRef('script-1', assetId))!

beforeEach(() => useReel.setState({ nodes: [], edges: [] }))
afterEach(() => useWorkflowConfig.setState({ files: {} }))

describe('asset setup', () => {
  it('offers only ratios of 1.5 and wider, in the image ratio order', () => {
    expect(ASSET_RATIOS).toEqual(['2:1', '16:9', '3:2', '21:9'])
  })

  it('starts at 2:1, standard quality and 2K on the model an image node gets', () => {
    const fresh = node('image')
    expect(assetSetup()).toEqual({ model: fresh.data.model, ratio: '2:1', quality: 'standard', resolution: '2K' })
  })

  it('starts on the last used image model and resets the settings when the model changes', () => {
    rememberUse('image', { model: 'z-image-turbo' })
    expect(assetSetup().model).toBe('z-image-turbo')
    expect(assetSetup('qwen-image-2.1')).toEqual({ model: 'qwen-image-2.1', ratio: '2:1', quality: 'standard', resolution: '2K' })
    rememberUse('image', { model: 'qwen-image-2.1' })
  })

  it('lists text-to-image custom workflows and leaves out edit workflows', () => {
    useWorkflowConfig.setState({ files: { generate: ['flux.json'], edit: ['kontext.json'] } })
    const ids = assetModels().map((m) => m.id)
    expect(ids).toContain(customId('generate', 'flux'))
    expect(ids).not.toContain(customId('edit', 'kontext'))
    expect(ids).toEqual(expect.arrayContaining(['qwen-image-2.1', 'z-image-turbo']))
  })

  it('falls back to the first listed model when the usual one cannot make the sheets', () => {
    useWorkflowConfig.setState({ files: { edit: ['kontext.json'] } })
    rememberUse('image', { model: customId('edit', 'kontext') })
    expect(assetSetup().model).toBe(assetModels()[0].id)
    rememberUse('image', { model: 'qwen-image-2.1' })
  })
})

describe('asset nodes', () => {
  const setup = { model: 'z-image-turbo', ratio: '21:9', quality: 'high', resolution: '1K' }

  it('carry the batch settings and are sized by the chosen ratio', () => {
    const n = host()
    const ids = assetBatch(n, [{ kind: 'character', asset: n.data.script!.characters[0], prompt: 'red coat' }, { kind: 'scene', asset: n.data.script!.scenes[0], prompt: 'old kitchen' }], setup)
    const [a, b] = ids.map((id) => useReel.getState().nodes.find((x) => x.id === id)!)
    expect(a.data.model).toBe('z-image-turbo')
    expect(a.data.settings).toEqual({ ratio: '21:9', quality: 'high', resolution: '1K', count: 1 })
    const [w, h] = sizeFor(ratioOf('21:9'))
    const group = useReel.getState().nodes.find((x) => x.id === a.parentId)!
    expect(group.position.x + a.position.x).toBe(n.position.x - 240 - w)
    expect(b.position.y - a.position.y).toBe(h + 40)
  })

  it('carry the settings picked in the single dialog', async () => {
    const n = host()
    await regenerateAsset(n, { kind: 'character', asset: n.data.script!.characters[0], prompt: 'red coat' }, setup)
    const a = bound('c1')
    expect(a.data.model).toBe('z-image-turbo')
    expect(a.data.settings).toMatchObject({ ratio: '21:9', resolution: '1K', quality: 'high' })
    expect(a.position.x).toBe(n.position.x - 80 - sizeFor(ratioOf('21:9'))[0])
  })

  it('use the defaults when the agent prepares the assets', () => {
    const n = host()
    expect(prepareAssets(n)).toHaveLength(2)
    expect(bound('s1').data.settings).toEqual({ ratio: '2:1', quality: 'standard', resolution: '2K', count: 1 })
    expect(bound('s1').data.model).toBe(assetSetup().model)
  })

  it('keep a placed image with the default settings', () => {
    const n = host()
    upstreamAsset(n, { kind: 'scene', asset: n.data.script!.scenes[0], prompt: 'old kitchen' }, assetSetup(), ['/a.png'])
    expect(bound('s1').data).toMatchObject({ outputs: ['/a.png'], settings: { ratio: '2:1' } })
  })
})
