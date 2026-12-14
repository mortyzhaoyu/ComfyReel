import { primaryInput } from '../actionkit/io'
import type { ActionDef, ActionInput, ActionValues } from '../actionkit/types'
import type { Stroke } from '../tools/image/ui/maskEdit'

export interface Painted { file: string; strokes: Stroke[] }

export const maskInput = (def: ActionDef): ActionInput | undefined =>
  primaryInput(def.io)?.kind === 'image' ? def.io.inputs.find((it) => it.role === 'mask') : undefined

export function paintedMask(def: ActionDef, values: ActionValues): [ActionInput, Painted] | null {
  const it = maskInput(def)
  const painted = it && (values[it.key] as Painted | undefined)
  return it && painted ? [it, painted] : null
}
