import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../platform/comfy/userStore', () => ({ readPref: async (_: string, fallback: unknown) => fallback, writePref: async () => {} }))
vi.mock('../platform/llm', async (load) => ({ ...(await load<typeof import('../platform/llm')>()), ask: vi.fn<() => Promise<string>>(async () => '{"shots": []}') }))

import { useReel } from '../canvas/store'
import { setToolPrompt, toolPrompt, useToolPrompts } from '../generation/toolPrompts'
import { ask } from '../platform/llm'
import { node } from '../__tests__/graph'
import { COMPOSE_GUIDE, composePrompts, composeSystem } from './compose'
import { assetPrompt, blankShot, scriptSystem, SHEETS, SHOT_MAX, SHOT_MIN, STORYBOARD_GUIDE } from './script'
import { presetBrief, presetOf } from './scriptPresets'

const FORMAT = 'Output one JSON object only'

afterEach(() => useToolPrompts.setState({ texts: {} }))

describe('script prompts', () => {
  it('sends the built-in storyboard guidance with the shot range filled in', () => {
    const system = scriptSystem()
    expect(system).toContain(STORYBOARD_GUIDE.replace('{min}', String(SHOT_MIN)).replace('{max}', String(SHOT_MAX)))
    expect(system).not.toMatch(/\{(min|max|guide)\}/)
  })

  it('puts an edited guidance in place of the built-in one and keeps the format', async () => {
    await setToolPrompt('script.storyboard', 'Shots last {min}-{max} s. Every character wears red shoes.', STORYBOARD_GUIDE)
    const system = scriptSystem()
    expect(system).toContain(`Shots last ${SHOT_MIN}-${SHOT_MAX} s. Every character wears red shoes.`)
    expect(system).not.toContain('signature accessories')
    expect(system).toContain(FORMAT)
    expect(system).toContain('"plot_description_entity_refs"')
    expect(scriptSystem('drama')).toBe(`${system}\n\n${presetBrief(presetOf('drama')!)}`)
  })

  it('goes back to the built-in guidance when restored', async () => {
    const before = scriptSystem()
    await setToolPrompt('script.storyboard', 'Anything.', STORYBOARD_GUIDE)
    await setToolPrompt('script.storyboard', null, STORYBOARD_GUIDE)
    expect(toolPrompt('script.storyboard', STORYBOARD_GUIDE)).toBe(STORYBOARD_GUIDE)
    expect(scriptSystem()).toBe(before)
  })

  it('adds the edited sheet text to an asset prompt', () => {
    const a = { id: 'c1', name: 'Ann', description: 'red coat' }
    expect(assetPrompt('character', a, 'noir')).toBe(`Ann: red coat ${SHEETS.character} [Visual style: noir]`)
    useToolPrompts.setState({ texts: { 'script.sheet.character': 'Turnaround, five views.' } })
    expect(assetPrompt('character', a, '')).toBe('Ann: red coat Turnaround, five views.')
    expect(assetPrompt('prop', a, '')).toContain(SHEETS.prop)
  })

  it('composes with the edited guidance and the fixed output format', async () => {
    expect(composeSystem()).toContain(COMPOSE_GUIDE)
    useToolPrompts.setState({ texts: { 'script.compose': 'Name the lens in every image_prompt.' } })
    const script = { title: 'T', style: '', characters: [], scenes: [], shots: [{ ...blankShot(1), plot: 'a' }] }
    useReel.setState({ nodes: [{ ...node('script', { script }), id: 'sc1' }], edges: [] })
    await composePrompts('sc1', [script.shots[0].id!], true)
    const system = vi.mocked(ask).mock.lastCall![1]
    expect(system).toBe(composeSystem())
    expect(system).toContain('Name the lens in every image_prompt.')
    expect(system).not.toContain(COMPOSE_GUIDE)
    expect(system).toContain(FORMAT)
  })
})
