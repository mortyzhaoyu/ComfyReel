import { isMediaKind, primaryInput } from '../actionkit/io'
import type { ActionDef, ActionValues } from '../actionkit/types'
import { derive, named } from '../canvas/derive'
import { CUSTOM_WIDTH } from '../canvas/layout'
import { rightOf } from '../canvas/placement'
import { useReel, type ReelNode } from '../canvas/store'
import { run } from '../generation/jobs'
import { isMediaOut, madeKind } from './kinds'
import { actionRef, customData } from './store'

function asksFirst(def: ActionDef): boolean {
  const primary = primaryInput(def.io)
  return def.io.inputs.some((it) => (it.kind === 'param' ? !it.random : it.kind === 'text' || (isMediaKind(it.kind) && it !== primary)))
}

export function applyAction(source: ReelNode, def: ActionDef, values: ActionValues = {}, start = !asksFirst(def), prompt = ''): string {
  const made = madeKind(def)
  if (isMediaOut(made)) return derive(source, made, { op: { type: actionRef(def.id), values }, ...named(def.name), prompt }, start)
  const { addNode, link } = useReel.getState()
  const id = addNode('custom', rightOf(source, CUSTOM_WIDTH), { ...customData(def.id), values, prompt })
  link(source.id, id)
  if (start) void run(id)
  return id
}
