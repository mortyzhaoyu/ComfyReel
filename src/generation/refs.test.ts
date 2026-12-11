import { beforeEach, describe, expect, it } from 'vitest'

import { media, node } from '../__tests__/graph'
import { useReel } from '../canvas/store'
import { customId, useWorkflowConfig } from './customWorkflows'
import { modelOf } from './models'
import { admitLink, loops } from './refs'
import { effectiveMode } from './videoModes'

const edge = (source: string, target: string) => ({ id: `e-${source}-${target}`, source, target })

beforeEach(() => useReel.setState({ nodes: [], edges: [] }))

describe('loops', () => {
  it('refuses the reverse of a link and a link that closes a longer loop', () => {
    const [a, b, c] = [node('image', {}, 0), node('image', {}, 1), node('video', {}, 2)]
    useReel.setState({ nodes: [a, b, c], edges: [edge(a.id, b.id), edge(b.id, c.id)] })
    expect(loops(b.id, a.id)).toBe(true)
    expect(loops(c.id, a.id)).toBe(true)
    expect(admitLink(c.id, a.id)).toBe(false)
    expect(loops(a.id, c.id)).toBe(false)
  })

  it('lets a memo link back into the chain it is fed from, but not straight back', () => {
    const [a, b, memo] = [node('image', {}, 0), node('image', {}, 1), node('memo', {}, 2)]
    useReel.setState({ nodes: [a, b, memo], edges: [edge(a.id, b.id), edge(b.id, memo.id)] })
    expect(loops(memo.id, a.id)).toBe(false)
    expect(loops(memo.id, b.id)).toBe(true)
  })
})

describe('custom image to video workflows', () => {
  it('take a first and a last frame and pick the frame modes', () => {
    useWorkflowConfig.setState({ files: { animate: ['h3-i2v.json'] } })
    const model = customId('animate', 'h3-i2v.json')
    const [a, b, c, video] = [node('image', { outputs: [media('a.png')] }, 0), node('image', { outputs: [media('b.png')] }, 1), node('image', { outputs: [media('c.png')] }, 2), node('video', { model }, 3)]
    useReel.setState({ nodes: [a, b, c, video], edges: [] })
    expect(admitLink(a.id, video.id)).toBe(true)
    useReel.setState({ edges: [edge(a.id, video.id)] })
    expect(admitLink(b.id, video.id)).toBe(true)
    useReel.setState({ edges: [edge(a.id, video.id), edge(b.id, video.id)] })
    expect(admitLink(c.id, video.id)).toBe(false)
    expect(useReel.getState().nodes.find((n) => n.id === video.id)?.data.model).toBe(model)
    const modes = modelOf(model)?.modes
    expect(effectiveMode(undefined, { images: 1, videos: 0, audios: 0 }, modes)).toBe('image')
    expect(effectiveMode('reference', { images: 2, videos: 0, audios: 0 }, modes)).toBe('frames')
    expect(effectiveMode(undefined, { images: 1, videos: 0, audios: 0 })).toBe('reference')
  })
})
