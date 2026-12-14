import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'

import { canvas, media, node } from '../__tests__/graph'
import { useReel } from '../canvas/store'
import { useTool } from '../tools/mode'
import { setRuntimeOps } from '../tools/ops'
import { Toolbar } from '../tools/ui/Toolbar'
import { useBrush } from './brush'
import { INVERT, OPTIONAL, SCALE } from './fixtures/defs'
import { actionOpDef } from './ops'
import { useActions } from './store'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const host = document.createElement('div')
let root: ReturnType<typeof createRoot> | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  useActions.setState({ list: [] })
})

describe('the Actions menu in a node toolbar', () => {
  it('opens the list from its main button and runs only the action picked by name', async () => {
    useActions.setState({ list: [INVERT, SCALE] })
    setRuntimeOps([INVERT, SCALE].map(actionOpDef))
    const src = media('a.png', 1024, 768)
    const target = canvas(node('image', { outputs: [src] }))
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root!.render(createElement(Toolbar, { node: target, src })))
    const split = [...host.querySelectorAll('.cr-tb-split')].find((el) => el.textContent === 'actions.toolbar')!
    const main = split.querySelector<HTMLButtonElement>('.cr-tb-split-main')!
    expect(main.getAttribute('aria-haspopup')).toBe('menu')
    await act(async () => main.click())
    expect(useReel.getState().nodes).toHaveLength(1)
    expect([...split.querySelectorAll('.cr-tb-menu button')].map((b) => b.textContent)).toEqual(['Invert', 'Half size'])
    await act(async () => main.click())
    expect(split.querySelector('.cr-tb-menu')).toBeNull()
    await act(async () => main.click())
    await act(async () => [...split.querySelectorAll<HTMLButtonElement>('.cr-tb-menu button')].find((b) => b.textContent === 'Half size')!.click())
    expect(useReel.getState().nodes.map((n) => n.data.op?.type ?? null)).toEqual([null, 'action:scale1'])
  })

  it('opens the mask brush on the image for an action with a mask input', async () => {
    const inputs = OPTIONAL.io.inputs.map((it) => (it.label === 'Overlay' ? { ...it, role: 'mask' as const } : it))
    const masked = { ...OPTIONAL, io: { ...OPTIONAL.io, inputs } }
    useActions.setState({ list: [masked] })
    setRuntimeOps([actionOpDef(masked)])
    const src = media('a.png', 1024, 768)
    const target = canvas(node('image', { outputs: [src] }))
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root!.render(createElement(Toolbar, { node: target, src })))
    const split = [...host.querySelectorAll('.cr-tb-split')].find((el) => el.textContent === 'actions.toolbar')!
    await act(async () => split.querySelector<HTMLButtonElement>('.cr-tb-split-main')!.click())
    await act(async () => split.querySelector<HTMLButtonElement>('.cr-tb-menu button')!.click())
    expect(useReel.getState().nodes).toHaveLength(1)
    expect(useTool.getState()).toMatchObject({ node: target.id, tool: 'actionMask' })
    expect(useBrush.getState()).toMatchObject({ action: masked.id, host: null })
    act(() => useTool.getState().close())
  })
})
