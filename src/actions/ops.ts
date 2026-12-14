import { primaryInput, promptInput } from '../actionkit/io'
import type { ActionDef, ActionValues } from '../actionkit/types'
import type { Inputs } from '../generation/generate'
import type { Op, OpDef } from '../tools/ops'
import { isMediaOut, madeKind } from './kinds'
import { maskInput } from './mask'
import { needOf } from './node'
import { actionBuilt, fill, type Sources } from './run'
import { actionById, actionRef, refId } from './store'

type ActionType = `action:${string}`

export interface ActionOp { type: ActionType; values: ActionValues }

declare module '../tools/ops' {
  interface ToolOps { [type: ActionType]: ActionOp }
}

const sources = (inputs: Inputs, prompt: string): Sources => ({
  media: { image: inputs.images, video: inputs.videos, audio: inputs.audios },
  bound: {},
  texts: inputs.prompt ? [inputs.prompt] : [],
  prompt,
})

export function actionOpDef(def: ActionDef): OpDef {
  const type = actionRef(def.id)
  const needs = primaryInput(def.io)?.kind
  const made = madeKind(def)
  const op: OpDef<ActionType> = {
    type,
    output: isMediaOut(made) ? made : 'image',
    needs: needs === 'image' || needs === 'video' || needs === 'audio' ? needs : null,
    ...(promptInput(def.io) ? { readsPrompt: true as const } : {}),
    missing: (o, inputs, typed) => needOf(def, fill(def, o.values, sources(inputs, typed ? type : ''))),
    build: (o, inputs, extra) => actionBuilt(def, o.values, sources(inputs, extra)),
  }
  return op as unknown as OpDef
}

export const opAction = (op: Op | undefined) => (op ? actionById(refId(op.type)) : undefined)

export const isActionOp = (op: Op | undefined): op is ActionOp => !!op && !!refId(op.type)

export function hasForm(op: Op | undefined): boolean {
  if (!isActionOp(op)) return false
  const def = opAction(op)
  return !def || !!maskInput(def) || def.io.inputs.some((it) => it.kind === 'param' || (it.kind === 'text' && !it.prompt))
}
