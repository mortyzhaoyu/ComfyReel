import { isMediaKind } from '../actionkit/io'
import { inputsOfKind } from '../actionkit/surface'
import type { ActionDef, ActionValues } from '../actionkit/types'
import { currentOutput, upstream, type ReelNode } from '../canvas/store'
import type { Need } from '../generation/generate'
import type { Built } from '../generation/ops'
import { plainText } from '../generation/plainText'
import { t } from '../platform/i18n'
import { carriesText, outKind, textOf } from './kinds'
import { paintedMask } from './mask'
import { actionBuilt, assign, fill, MEDIA, missingOf, type Pool, type Sources } from './run'
import { actionById, refId } from './store'

export function hostsAction(node: ReelNode): boolean {
  if (node.type === 'custom') return true
  return !node.data.op && (node.type === 'image' || node.type === 'video' || node.type === 'audio') && !!refId(node.data.model)
}

const hostedDef = (node: ReelNode) => actionById(node.type === 'custom' ? node.data.action : refId(node.data.model))

const valueOf = (n: ReelNode) => (carriesText(n) ? plainText(textOf(n)) : currentOutput(n) ?? '')

function poolOf(node: ReelNode): Pool<ReelNode> {
  const ups = upstream(node.id).filter((n) => valueOf(n))
  const bind = node.type === 'custom' ? node.data.bind ?? {} : {}
  const bound: Record<string, ReelNode> = {}
  for (const [key, id] of Object.entries(bind)) {
    const from = ups.find((n) => n.id === id)
    if (from) bound[key] = from
  }
  const free = ups.filter((n) => !Object.values(bound).includes(n))
  return { media: Object.fromEntries(MEDIA.map((kind) => [kind, free.filter((n) => outKind(n) === kind)])), bound, texts: free.filter(carriesText) }
}

export const feeds = (node: ReelNode, def: ActionDef) => assign(def, poolOf(node), paintedMask(def, node.data.values ?? {})?.[0].key)

export function sourcesOf(node: ReelNode): Sources {
  const pool = poolOf(node)
  return {
    media: Object.fromEntries(Object.entries(pool.media).map(([kind, list]) => [kind, list.map(valueOf)])),
    bound: Object.fromEntries(Object.entries(pool.bound).map(([key, n]) => [key, valueOf(n)])),
    texts: pool.texts.map(valueOf),
    prompt: node.data.prompt.trim(),
  }
}

export function nodeBuilt(node: ReelNode): Promise<Built> {
  const def = hostedDef(node)
  if (!def) return Promise.reject(new Error(t('actions.gone')))
  return actionBuilt(def, node.data.values ?? {}, sourcesOf(node))
}

export function nodeMissing(node: ReelNode, def: ActionDef): string[] {
  return missingOf(def, fill(def, node.data.values ?? {}, sourcesOf(node))).map((it) => it.label)
}

export function needOf(def: ActionDef, values: ActionValues): Need | null {
  const missing = missingOf(def, values)
  return missing.some((it) => isMediaKind(it.kind)) ? 'media' : missing.length ? 'prompt' : null
}

export function nodeNeed(node: ReelNode): Need | null {
  const def = hostedDef(node)
  if (!def) return node.type === 'custom' ? 'media' : null
  return needOf(def, fill(def, node.data.values ?? {}, sourcesOf(node)))
}

export function slotsFor(target: ReelNode, from: ReelNode): { limit: number; used: number } | null {
  const def = target.type === 'custom' ? actionById(target.data.action) : undefined
  const kind = outKind(from)
  if (!def || !kind) return null
  const used = upstream(target.id).filter((n) => n.id !== from.id && outKind(n) === kind).length
  return { limit: inputsOfKind(def, kind).length, used }
}
