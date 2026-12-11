import { create } from 'zustand'

import { api, choices, loadModelPaths, loadWorkflow, modelPath, type PromptGraph } from '../platform/comfy/api'
import { hostNames, refreshInstanceStatus, useInstances } from '../platform/comfy/instances'
import { targetHosts } from '../platform/comfy/queue'
import { t } from '../platform/i18n'
import { SFX, SFX_MODELS, STEM_MODELS, STEMS } from '../audio/sfx'
import { COSYVOICE, SPEECH_GRAPHS } from '../audio/speech'
import { VACE, VACE_MODELS } from '../tools/video/subjectVace'
import type { CustomAction } from './customMarkers'
import { customId, customRef, useWorkflowConfig } from './customWorkflows'
import { actionRef, refId, useActions } from '../actions/store'
import { primaryOutput } from '../actionkit/io'
import { resultKind, surfaceOf } from '../actionkit/surface'

export type Kind = 'text' | 'image' | 'video' | 'audio' | 'group' | 'script' | 'director3d' | 'memo' | 'style' | 'custom'

export type MediaKind = 'image' | 'video' | 'audio'

export interface ModelDef {
  id: string
  kind: Kind
  label: string
  desc: string
  eta: number
  graphs: string[]
  refs?: Partial<Record<'image' | 'video' | 'audio', number>>
  /** LoRA family this model takes (see loras.ts). */
  lora?: string
  durations?: [number, number]
  dir?: { name: string; files: string[] }
  custom?: CustomAction
  action?: string
  like?: string
  modes?: VideoMode[]
}

export const MODELS: ModelDef[] = [
  {
    id: 'qwen-image-2.1',
    kind: 'image',
    label: 'Qwen Image 2.1',
    desc: t('models.qwen21'),
    eta: 40,
    graphs: ['qwen-image-2.1-t2i.api.json', 'edit-qwen-image-2.1.api.json'],
    refs: { image: 9 },
    lora: 'qwen-image-2.1',
  },
  { id: 'z-image-turbo', kind: 'image', label: 'Z-Image Turbo', desc: t('models.zImage'), eta: 10, graphs: ['z-image-turbo-t2i.api.json'], lora: 'z-image' },
  {
    id: 'minimax-h3',
    kind: 'video',
    label: 'MiniMax H3',
    desc: t('models.h3'),
    eta: 120,
    graphs: ['t2v-minimax-h3.api.json', 'i2v-minimax-h3.api.json', 'r2v-minimax-h3.api.json'],
    refs: { image: 17, video: 3, audio: 3 },
    durations: [5, 15],
    lora: 'minimax-h3',
  },
  { id: 'ace-step', kind: 'audio', label: 'ACE-Step', desc: t('models.aceStep'), eta: 40, graphs: ['music-ace-step.api.json'] },
  { id: 'stable-audio', kind: 'audio', label: 'Stable Audio Open', desc: t('models.stableAudio'), eta: 20, graphs: ['sfx-stable-audio.api.json'] },
  { id: 'kokoro', kind: 'audio', label: 'Kokoro', desc: t('models.kokoro'), eta: 5, graphs: ['speech-kokoro.api.json'] },
  {
    id: 'index-tts',
    kind: 'audio',
    label: 'IndexTTS 2',
    desc: t('models.indexTts'),
    eta: 30,
    graphs: ['voice-clone-indextts.api.json'],
    refs: { audio: 1 },
    dir: {
      name: 'IndexTTS-2',
      files: [
        'bpe.model',
        'config.yaml',
        'feat1.pt',
        'feat2.pt',
        'gpt.pth',
        's2mel.pth',
        'wav2vec2bert_stats.pt',
        'qwen0.6bemo4-merge',
        'campplus_cn_common.bin',
        'semantic_codec',
        'w2v-bert-2.0',
        'bigvgan',
      ],
    },
  },
  { id: 'cosyvoice', kind: 'audio', label: 'CosyVoice 3', desc: t('models.cosyvoice'), eta: 20, graphs: [COSYVOICE], refs: { audio: 1 } },
]

const VECTORIZE = 'vectorize-unlimited-svg.api.json'

const TRACE = 'vectorize-vtracer.api.json'

const REF_MODES: VideoMode[] = ['reference', 'imageRef', 'videoRef', 'audioRef']

const AS_MODEL: Partial<Record<CustomAction, Pick<ModelDef, 'kind' | 'like' | 'modes' | 'refs'>>> = {
  generate: { kind: 'image', like: 'z-image-turbo' },
  edit: { kind: 'image', like: 'qwen-image-2.1', refs: { image: 2 } },
  video: { kind: 'video', like: 'minimax-h3', modes: ['text'] },
  animate: { kind: 'video', like: 'minimax-h3', modes: ['image', 'frames'], refs: { image: 2 } },
  refVideo: { kind: 'video', like: 'minimax-h3', modes: REF_MODES, refs: { image: 9, video: 3, audio: 3 } },
  music: { kind: 'audio', like: 'ace-step' },
  sfx: { kind: 'audio', like: 'stable-audio' },
  speech: { kind: 'audio', like: 'kokoro' },
  clone: { kind: 'audio', like: 'cosyvoice', refs: { audio: 1 } },
}

export function customModels(kind?: Kind): ModelDef[] {
  const { files, refSlots } = useWorkflowConfig.getState()
  return (Object.keys(AS_MODEL) as CustomAction[]).flatMap((action) => {
    const spec = AS_MODEL[action]!
    if (kind && spec.kind !== kind) return []
    const desc = t('customWorkflows.customModelDesc', t(`customWorkflows.action.${action}`))
    return (files[action] ?? []).map((file) => ({
      id: customId(action, file), label: file.replace(/\.json$/, ''), desc, eta: 0, graphs: [], custom: action, ...spec, refs: (action === 'refVideo' && refSlots[file]) || spec.refs,
    }))
  })
}

const REF_KINDS = ['image', 'video', 'audio'] as const

export function actionModels(kind?: Kind): ModelDef[] {
  return useActions.getState().list.flatMap((def) => {
    const made = resultKind(primaryOutput(def.io)?.kind)
    if (surfaceOf(def) !== 'model' || (made !== 'image' && made !== 'video' && made !== 'audio') || (kind && kind !== made)) return []
    const refs = Object.fromEntries(REF_KINDS.map((k) => [k, def.io.inputs.filter((it) => it.kind === k).length]))
    return [{ id: actionRef(def.id), kind: made, label: def.name, desc: def.description || t('actions.modelDesc'), eta: 0, graphs: [], action: def.id, refs }]
  })
}

export const modelOf = (id: string) => MODELS.find((m) => m.id === id)
  ?? (customRef(id) ? customModels().find((m) => m.id === id) : refId(id) ? actionModels().find((m) => m.id === id) : undefined)

export const customOf = (id: string) => customRef(id)?.action

export const likeOf = (id: string) => modelOf(id)?.like ?? id

export const loraBase = (family: string | null) => MODELS.find((m) => m.kind === 'image' && m.lora && m.lora === family)?.id

/** Whether an image or video model takes LoRAs: the built-in ones that name a family, and the custom workflows. */
export const takesLoras = (id: string) => {
  const m = modelOf(id)
  return (m?.kind === 'image' || m?.kind === 'video') && (!!m.lora || !!m.custom)
}

const MODEL_FILE = /\.(safetensors|sft|ckpt|pt|pth|bin|gguf)$/

let missing: Record<string, string[]> | null = null

const LOCAL = 'local'

type ClassInfo = { input: Record<string, Record<string, unknown>> }

/** A node's inputs on `host`; undefined when the host does not have that node, null when the host cannot be reached. */
async function classInfo(name: string, host: string): Promise<ClassInfo | undefined | null> {
  const res = await api(`${host === LOCAL ? '' : `/comfyreel/remote/object_info/${host}`}/${host === LOCAL ? 'object_info/' : ''}${encodeURIComponent(name)}`).catch(() => null)
  if (!res || res.status >= 500) return null
  return res.ok ? (await res.json())[name] : undefined
}

const baseName = (file: unknown) => String(file).replaceAll('\\', '/').split('/').pop()

function unmet(graph: PromptGraph, info: Record<string, ClassInfo | undefined>, host: string): string[] {
  return [...new Set(Object.values(graph).flatMap(({ class_type, inputs }) => {
    const def = info[class_type]
    if (!def) return [class_type]
    const specs = { ...def.input.required, ...def.input.optional }
    const has = (options: unknown[], v: string) => (host === LOCAL ? options.includes(v) || options.includes(modelPath(v)) : options.some((o) => o === v || baseName(o) === v))
    return Object.entries(inputs).flatMap(([k, v]) => (typeof v === 'string' && MODEL_FILE.test(v) && !has(choices(specs[k]), v) ? [v] : []))
  }))]
}

/** What each graph lacks on `host`; null when the host cannot be reached, which says nothing about what it has. */
async function unmetOn(host: string, names: string[], graphs: PromptGraph[], classes: string[]): Promise<Record<string, string[]> | null> {
  // a machine the status probe found offline would make every class lookup wait for its timeout
  if (host !== LOCAL && useInstances.getState().statuses[host]?.online === false) return null
  const found = await Promise.all(classes.map(async (c) => [c, await classInfo(c, host)] as const))
  if (found.some(([, i]) => i === null)) return null
  const info = Object.fromEntries(found) as Record<string, ClassInfo | undefined>
  const missing = Object.fromEntries(names.map((name, i) => [name, unmet(graphs[i], info, host)]))
  if (host !== LOCAL) return missing
  await localDirs(missing)
  return missing
}

async function localDirs(found: Record<string, string[]>) {
  await Promise.all(MODELS.map(async ({ dir, graphs: [graph] }) => {
    if (!dir) return
    const res = await fetch(`/comfyreel/model-dir/${encodeURIComponent(dir.name)}`)
    if (!res.ok) return
    const have: string[] = await res.json()
    found[graph].push(...dir.files.filter((f) => !have.includes(f)).map((f) => `${dir.name}/${f}`))
  }))
}

/** The machines the last model check could not reach, and when it ran; a check runs again when the menu that shows its result opens. */
export const useModelCheck = create<{ unreachable: string[]; at: number }>(() => ({ unreachable: [], at: 0 }))

/** False until the first model check is back: controls that show what is installed say they are checking. */
export const useModelsChecked = () => useModelCheck((c) => c.at > 0)

const RECHECK_MS = 60000

let checking: Promise<void> | null = null
let watched = false

/** Checks again when an instance goes on- or offline. */
function watchInstances() {
  if (watched) return
  watched = true
  let online = ''
  useInstances.subscribe(({ statuses }) => {
    const now = Object.values(statuses).map((s) => `${s.id}:${s.online}`).sort().join()
    if (online && now !== online) void loadModels()
    online = now
  })
}

export function loadModels(): Promise<void> {
  watchInstances()
  // a check that cannot reach the server leaves the old result; the next instance change or menu opening checks again
  checking ??= checkModels().catch(() => {}).finally(() => {
    checking = null
    if (!useModelCheck.getState().at) useModelCheck.setState({ at: Date.now() })
  })
  return checking
}

/** Checks again when the last check could not reach a machine, or when it is older than a minute; asks the machines whether they are up first. */
export function recheckModels() {
  const { unreachable, at } = useModelCheck.getState()
  if (unreachable.length || Date.now() - at > RECHECK_MS) void refreshInstanceStatus().catch(() => {}).then(loadModels)
}

async function checkModels() {
  await loadModelPaths()
  const inline: Record<string, PromptGraph> = { [VACE]: VACE_MODELS, [SFX]: SFX_MODELS, [STEMS]: STEM_MODELS, ...SPEECH_GRAPHS }
  const names = [...new Set([...MODELS.flatMap((m) => m.graphs), ...Object.keys(inline), VECTORIZE, TRACE])]
  const graphs = await Promise.all(names.map((name) => inline[name] ?? loadWorkflow(name)))
  const classes = [...new Set(graphs.flatMap((g) => Object.values(g).map((n) => n.class_type)))]
  const hosts = targetHosts()
  const perHost = await Promise.all(hosts.map((host) => unmetOn(host, names, graphs, classes)))
  const reached = perHost.filter((found): found is Record<string, string[]> => !!found)
  missing = Object.fromEntries(names.map((name) => [name, reached.map((found) => found[name]).reduce((best, cur) => (cur.length < best.length ? cur : best), reached[0]?.[name] ?? [])]))
  useModelCheck.setState({ unreachable: hosts.filter((_, i) => !perHost[i]), at: Date.now() })
}

/** The machines the last check could not reach, by name, when none of the machines a job may run on answered. */
export function unreachableNames(): string[] {
  const { unreachable } = useModelCheck.getState()
  if (!unreachable.length || unreachable.length < targetHosts().length) return []
  return hostNames(unreachable)
}

export const missingIn = (graph: string) => missing?.[graph] ?? []

function notInstalled(graph: string): string | undefined {
  const [miss] = missingIn(graph)
  return miss && t('models.notInstalled', miss)
}

export const sfxMissing = () => notInstalled(SFX)

export const stemMissing = () => notInstalled(STEMS)

export const vectorizeMissing = () => (useWorkflowConfig.getState().tools.vectorize ? undefined : notInstalled(VECTORIZE))

export const traceMissing = () => (missingIn(TRACE).length ? t('models.needsRequirements') : undefined)

const missingFor = (id: string) => missingIn(modelOf(id)?.graphs[0] ?? '')

export const installed = (id: string) => !missingFor(id).length

export const cloneModel = (saved?: string) => (saved && CLONE_MODELS.includes(saved) && installed(saved) ? saved : installed('index-tts') ? 'index-tts' : 'cosyvoice')

export function modelsFor(kind: Kind): ModelDef[] {
  const all = MODELS.filter((m) => m.kind === kind)
  const ok = all.filter((m) => !missingFor(m.id).length)
  return [...(ok.length ? ok : all), ...customModels(kind), ...actionModels(kind)]
}

export const VIDEO_MODES = ['text', 'image', 'frames', 'imageRef', 'videoRef', 'audioRef', 'talking', 'reference', 'keyframes', 'long'] as const
export type VideoMode = typeof VIDEO_MODES[number]

export const CAMERA_PROMPTS: Record<string, string> = {
  '': '',
  static: 'static locked-off camera',
  pushIn: 'slow push-in toward the subject',
  pullOut: 'slow pull-back revealing the scene',
  panLeft: 'camera pans left',
  panRight: 'camera pans right',
  tiltUp: 'camera tilts up',
  tiltDown: 'camera tilts down',
  orbit: 'camera orbits around the subject',
  tracking: 'tracking shot following the subject',
  crane: 'crane shot rising up over the scene',
  handheld: 'handheld camera with natural shake',
  truckLeft: 'camera trucks sideways to the left, keeping the subject in frame',
  truckRight: 'camera trucks sideways to the right, keeping the subject in frame',
  craneDown: 'crane shot descending from high above down to eye level',
  pedestalUp: 'camera rises straight up on a pedestal, level and steady',
  dollyZoom: 'dolly zoom: the camera moves back while the lens zooms in, the background stretches behind the subject',
  arc: 'camera arcs in a smooth half circle around the subject',
  followBehind: 'camera follows close behind the subject as they walk forward',
  aerial: 'high aerial drone shot gliding slowly over the scene',
  fpv: 'fast FPV drone flight weaving low through the scene toward the subject',
}

export const IMAGE_RATIOS = ['1:1', '1:2', '2:1', '9:16', '16:9', '3:4', '4:3', '3:2', '2:3', '5:4', '4:5', '21:9', '9:21']
export const VIDEO_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']
export const AUTO_RATIO = 'auto'
export const QUALITIES = ['low', 'standard', 'high', 'ultra', 'max']
export const RESOLUTIONS = ['1K', '2K', '4K']
export const BACKGROUNDS = ['auto', 'keep', 'transparent']
export const COUNTS = [1, 2, 4]
export const VIDEO_COUNTS = [1, 2, 3, 4]
export const VIDEO_DURATIONS = [5, 8, 10, 15]
export const AUDIO_DURATIONS = [30, 60, 120, 180, 240]
export const SFX_DURATIONS = [5, 10, 20, 30, 47]
export const VOICES = ['zf_xiaoxiao', 'zf_xiaobei', 'zf_xiaoyi', 'zm_yunxi', 'zm_yunjian', 'zm_yunyang', 'af_heart', 'af_bella', 'am_adam', 'am_michael', 'bf_emma', 'bm_george', 'jf_alpha', 'jm_kumo']
export const HAN = /[㐀-鿿]/
export const KANA = /[぀-ヿ]/
export const textVoice = (text: string) => (KANA.test(text) ? 'jf_alpha' : HAN.test(text) ? 'zf_xiaoxiao' : 'af_heart')
export const SPEECH_MODELS =['kokoro', 'index-tts', 'cosyvoice']
export const CLONE_MODELS = ['index-tts', 'cosyvoice']

/** The longest continuous take made in one sampling pass with context windows (30.7 s took 808 s at 480p fast on a Spark). */
export const ONE_PASS_MAX = 30
export const ANY_DURATION: [number, number] = [1, 30]
export const durationsOf = (id: string) => modelOf(id)?.durations ?? ANY_DURATION

export function ratioOf(ratio: string): number {
  if (ratio === AUTO_RATIO) return 16 / 9
  const [a, b] = ratio.split(':').map(Number)
  return a / b
}
