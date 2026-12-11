import { t } from '../i18n'

export type PromptGraph = Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: { title?: string } }>

export interface FileRef { filename: string; subfolder: string; type: string }

function comfyUser(): string | null {
  try { return localStorage.getItem('Comfy.userId') } catch { return null }
}

export function api(path: string, init?: RequestInit) {
  const user = comfyUser()
  const headers = new Headers(init?.headers)
  if (user) headers.set('Comfy-User', user)
  return fetch(`/api${path}`, { ...init, headers })
}

export const send = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export async function call<T>(path: string, init?: RequestInit): Promise<T | null> {
  const res = await api(path, { cache: 'no-store', ...init })
  if (res.status === 404) return null
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? `${path} failed: ${res.status}`)
  return body as T
}

export function viewUrl(ref: FileRef): string {
  return `/api/view?${new URLSearchParams({ filename: ref.filename, subfolder: ref.subfolder, type: ref.type })}`
}

export function annotated(src: string): string {
  const q = new URL(src, location.origin).searchParams
  const sub = q.get('subfolder')
  return `${sub ? `${sub}/` : ''}${q.get('filename')} [${q.get('type') || 'input'}]`
}

let maxUpload: Promise<number> | undefined
const maxUploadSize = () => (maxUpload ??= api('/features').then((r) => r.json()).then((f) => f.max_upload_size))

export async function sizeError(file: Blob, name: string): Promise<string | null> {
  const max = await maxUploadSize()
  return file.size > max ? t('shell.uploadTooLarge', name, Math.round(max / 1048576)) : null
}

export async function uploadFile(file: Blob, name: string): Promise<string> {
  const tooLarge = await sizeError(file, name)
  if (tooLarge) throw new Error(tooLarge)
  const body = new FormData()
  body.append('image', file, name)
  body.append('subfolder', 'comfyreel')
  body.append('type', 'input')
  const res = await api('/upload/image', { method: 'POST', body })
  if (!res.ok) throw new Error(`upload failed: ${res.status}`)
  const data = await res.json()
  return viewUrl({ filename: data.name, subfolder: data.subfolder ?? 'comfyreel', type: data.type ?? 'input' })
}

export async function loadWorkflow(name: string): Promise<PromptGraph> {
  const res = await fetch(`/comfyreel/workflows/${encodeURIComponent(name)}`)
  if (!res.ok) throw new Error(`workflow ${name} not found`)
  return res.json()
}

export const titleTags = (node: PromptGraph[string]) => (node._meta?.title ?? '').toLowerCase().split(/[\s,]+/).filter((w) => w.startsWith('@'))

export async function loadNamed<T extends string>(workflow: string, ...names: T[]): Promise<{ graph: PromptGraph; id: Record<T, string> }> {
  const graph = await loadWorkflow(workflow)
  const ids = Object.keys(graph)
  const id = Object.fromEntries(names.map((name) => {
    const found = ids.find((k) => titleTags(graph[k]).includes(`@${name.toLowerCase()}`))
    if (!found) throw new Error(`workflow ${workflow} has no node titled @${name}`)
    return [name, found]
  }))
  return { graph, id: id as Record<T, string> }
}

let modelPaths: Record<string, string> = {}

export async function loadModelPaths() {
  const res = await fetch('/comfyreel/model-paths')
  modelPaths = res.ok ? await res.json() : {}
}

export const modelPath = (name: string) => modelPaths[name] ?? name

export const choices = (spec: unknown): unknown[] => (Array.isArray(spec) ? (Array.isArray(spec[0]) ? spec[0] : spec[1]?.options ?? []) : [])

async function inputSpecs(classType: string): Promise<Record<string, unknown>> {
  const res = await api(`/object_info/${encodeURIComponent(classType)}`).catch(() => null)
  const info = res?.ok ? (await res.json())[classType] : undefined
  return { ...info?.input?.required, ...info?.input?.optional }
}

export async function withModelPaths(prompt: PromptGraph): Promise<PromptGraph> {
  const mapped = (v: unknown): v is string => typeof v === 'string' && v in modelPaths
  const classes = [...new Set(Object.values(prompt).filter((node) => Object.values(node.inputs).some(mapped)).map((node) => node.class_type))]
  const specs = Object.fromEntries(await Promise.all(classes.map(async (c) => [c, await inputSpecs(c)] as const)))
  return Object.fromEntries(Object.entries(prompt).map(([id, node]) => [id, {
    ...node,
    inputs: Object.fromEntries(Object.entries(node.inputs).map(([k, v]) => [k, mapped(v) && !choices(specs[node.class_type]?.[k]).includes(v) ? modelPaths[v] : v])),
  }]))
}
