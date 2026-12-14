import { buildPrompt } from '../actionkit/build'
import { isMediaKind, promptInput } from '../actionkit/io'
import { inputsOfKind } from '../actionkit/surface'
import type { ActionDef, ActionInput, ActionValues, MediaKind } from '../actionkit/types'
import { coerce, valueFor } from '../actionkit/values'
import type { Built } from '../generation/ops'
import { annotated } from '../platform/comfy/api'
import { t } from '../platform/i18n'
import { paintedMask } from './mask'
import { objectInfo } from './objectInfo'

export const MEDIA: MediaKind[] = ['image', 'video', 'audio', 'model']

export interface Pool<T> {
  media: Partial<Record<MediaKind, T[]>>
  bound: Record<string, T>
  texts: T[]
}

export interface Sources extends Pool<string> {
  prompt: string
}

export function assign<T>(def: ActionDef, pool: Pool<T>, painted?: string): Record<string, T> {
  const out: Record<string, T> = {}
  const take = (it: ActionInput, queue: T[]) => {
    const value = pool.bound[it.key] ?? queue.shift()
    if (value !== undefined) out[it.key] = value
  }
  for (const kind of MEDIA) {
    const queue = [...(pool.media[kind] ?? [])]
    for (const it of inputsOfKind(def, kind)) if (it.key !== painted) take(it, queue)
  }
  const texts = [...pool.texts]
  const prompt = promptInput(def.io)
  for (const it of [...(prompt ? [prompt] : []), ...inputsOfKind(def, 'text').filter((x) => !x.prompt)]) take(it, texts)
  return out
}

export function fill(def: ActionDef, values: ActionValues, src: Sources): ActionValues {
  const painted = paintedMask(def, values)
  const given = assign(def, src, painted?.[0].key)
  const out: ActionValues = { ...values, ...given, ...(painted ? { [painted[0].key]: painted[1].file } : {}) }
  const prompt = promptInput(def.io)
  const text = prompt ? [given[prompt.key], src.prompt].filter(Boolean).join('\n').trim() : ''
  if (prompt && text) out[prompt.key] = text
  return out
}

const empty = (v: unknown) => v === undefined || v === null || v === ''

export function missingOf(def: ActionDef, values: ActionValues): ActionInput[] {
  return def.io.inputs.filter((it) => it.required && it.kind !== 'param' && (isMediaKind(it.kind) ? empty(values[it.key]) : empty(coerce(it, valueFor(it, values)))))
}

export async function actionBuilt(def: ActionDef, values: ActionValues, src: Sources): Promise<Built> {
  const filled = fill(def, values, src)
  const missing = missingOf(def, filled)
  if (missing.length) throw new Error(t('actions.missing', missing.map((it) => it.label).join(', ')))
  for (const it of def.io.inputs) if (isMediaKind(it.kind) && typeof filled[it.key] === 'string') filled[it.key] = annotated(filled[it.key] as string)
  const info = await objectInfo().catch(() => undefined)
  const { graph, outputs } = buildPrompt(def, filled, { objectInfo: info })
  if (!outputs.length) throw new Error(t('actions.noOutput'))
  const mask = paintedMask(def, values)?.[0]
  if (mask && graph[mask.node]?.class_type === 'LoadImageMask') graph[mask.node].inputs.channel = 'alpha'
  return { graph, result: outputs[0].node, outputs }
}
