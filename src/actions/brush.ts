import { create } from 'zustand'

import { primaryInput } from '../actionkit/io'
import type { ActionDef, ActionValues } from '../actionkit/types'
import { focusOn } from '../canvas/focus'
import { currentOutput, nodeById, upstream, useReel, type ReelNode } from '../canvas/store'
import type { Stroke } from '../tools/image/ui/maskEdit'
import { ACTION_BRUSH, useTool } from '../tools/mode'
import { outKind } from './kinds'
import { maskInput, paintedMask, type Painted } from './mask'
import { feeds } from './node'
import { isActionOp } from './ops'

export const useBrush = create<{ action: string; host: string | null; strokes: Stroke[] }>(() => ({ action: '', host: null, strokes: [] }))

useTool.subscribe((s) => { if (s.tool !== ACTION_BRUSH && useBrush.getState().action) useBrush.setState({ action: '', host: null, strokes: [] }) })

export const hostValues = (host: ReelNode): ActionValues => (isActionOp(host.data.op) ? host.data.op.values : host.data.values ?? {})

export function paintOn(host: ReelNode, def: ActionDef): ReelNode | undefined {
  const from = host.type === 'custom'
    ? feeds(host, def)[primaryInput(def.io)!.key]
    : upstream(host.id).find((n) => outKind(n) === 'image' && currentOutput(n))
  return from?.type === 'image' && currentOutput(from) ? from : undefined
}

export function openBrush(image: string, def: ActionDef, host?: ReelNode) {
  useBrush.setState({ action: def.id, host: host?.id ?? null, strokes: host ? paintedMask(def, hostValues(host))?.[1].strokes ?? [] : [] })
  if (host) focusOn([image])
  useTool.getState().open(image, ACTION_BRUSH)
}

export function setPainted(id: string, def: ActionDef, painted: Painted | null) {
  const host = nodeById(id)
  if (!host) return
  const values = { ...hostValues(host) }
  const key = maskInput(def)!.key
  if (painted) values[key] = painted
  else delete values[key]
  const { op } = host.data
  useReel.getState().patch(id, isActionOp(op) ? { op: { ...op, values } } : { values })
}
