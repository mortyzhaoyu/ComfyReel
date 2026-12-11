import { attachedPrompt } from './attachment'
import { shotListFrom } from '../tools/video/breakdown'
import { camerasDeferred, stripCameras, withCameras } from './cameraPresets'
import { annotated, loadNamed } from '../platform/comfy/api'
import { applySteps, customModel, tooManyRefs, type Adapt } from './customWorkflows'
import { SLOT_MARKERS, type CustomValues } from './customMarkers'
import { t } from '../platform/i18n'
import { directionPrompt } from '../direction/direction'
import { withPaletteGrade } from '../direction/grade'
import { ask, WRITER_SYSTEM } from '../platform/llm'
import { resolveMarks } from './marks'
import { plainText } from './plainText'
import { chainLoras, chainLorasOn, stackLoras, type LoraPick } from './loras'
import { materialOf } from './materials'
import { imageDims, videoDims } from '../platform/media'
import { AUTO_RATIO, CLONE_MODELS, customOf, durationsOf, HAN, KANA, likeOf, missingIn, modelOf, ONE_PASS_MAX, ratioOf, takesLoras, VOICES, type VideoMode } from './models'
import type { SpeechSettings } from './settings'
import { spokenLine } from '../audio/speechScript'
import { KEEP, SOUNDTRACK, soundtrackIndex, withSoundtrack } from './soundtrack'
import { longTake, SINGLE_TAKE, takePlan } from './longTake'
import { alignFrames, FPS, OVERLAP, takeGraph } from './continuation'
import { mediaInfo } from '../platform/mediaInfo'
import { SCORED, withPictureMood, withVideoFrames } from './linkMedia'
import type { Built } from './ops'
import { finishImage } from './finish'
import { opGraph, opMissing } from '../tools/ops'
import { scriptSystem } from '../script/script'
import episodeAssets from '../script/prompts/episode-assets.md?raw'
import { collageSlot, DIRECT_REFS, MAX_REF_IMAGES, refCollage, refTag } from './refCollage'
import { imageSize, videoSize } from './size'
import { COSYVOICE, cosyInstruct, fillerTags, indexTemperature, MUSIC_LEVEL_DB, SFX_LEVEL_DB, SPEECH_GRAPHS, withEffects, withLoudness, withPitch, withVolume } from '../audio/speech'
import { currentOutput, isEdit, isKind, upstream, type NodeOf, type ReelNode } from '../canvas/store'
import { nodeDirection, nodeStyle } from './styleNode'
import { TALK, withTalking } from './talking'
import { withControl } from '../tools/video/videoOps'
import { effectiveMode, FINAL_NOTE } from './videoModes'
import { kokoroStandIn, readsInstead } from '../audio/speechSupport'
import { toolPrompt } from './toolPrompts'
import { keyframeSlots, keyframeTakes } from './keyframes'
import { activeShots, shotPrompt, shotsProblem, shotsTotal } from './shots'
import { editGraph, i2vGraph, t2iGraph, withContextWindows } from './workflows'
import { carriesText, outKind, textOf } from '../actions/kinds'
import { hostsAction, nodeBuilt, nodeNeed } from '../actions/node'

const seed = (fixed?: number) => (fixed !== undefined && fixed >= 0 ? fixed : Math.floor(Math.random() * 2 ** 31))

const STEPS: Record<string, Record<string, number>> = { 'qwen-image-2.1': { low: 12, standard: 25, high: 40, ultra: 50, max: 60 } }

export const tunable = (model: string) => model in STEPS

const takeSeconds = (node: NodeOf<'video'>) => Math.min(node.data.settings.duration, modelOf(node.data.model)?.durations?.[1] ?? node.data.settings.duration)

export interface Inputs { prompt: string; images: string[]; videos: string[]; audios: string[]; names: Record<'image' | 'video' | 'audio', string[]>; control?: string }

/** The motion control (depth or pose video) connected to a video node, made or still to be made. */
export const controlOf = (node: ReelNode): ReelNode | undefined =>
  node.type === 'video' && !node.data.op ? upstream(node.id).find((n) => n.type === 'video' && n.data.op?.type === 'motion') : undefined

/** What a video node will be given once the nodes it is connected to have run: a picture still being rendered counts. */
export function plannedCounts(node: ReelNode) {
  const ups = upstream(node.id).filter((n) => n.data.op?.type !== 'motion')
  const count = (kind: string) => ups.filter((n) => outKind(n) === kind && (currentOutput(n) || n.data.prompt.trim() || n.data.job)).length
  return { images: count('image'), videos: count('video'), audios: count('audio') }
}

export function gatherInputs(node: ReelNode): Inputs {
  const ups = upstream(node.id)
  // media models get plain text; text-to-text keeps the Markdown
  const media = node.type === 'image' || node.type === 'video' || node.type === 'audio'
  const texts = ups.filter(carriesText).map((n) => (media ? plainText(textOf(n)) : textOf(n).trim())).filter(Boolean)
  const withOutput = (kind: string) => ups.filter((n) => outKind(n) === kind && currentOutput(n))
  const isControl = (n: ReelNode) => node.type === 'video' && !node.data.op && n.data.op?.type === 'motion'
  const control = withOutput('video').find(isControl)
  const [images, videos, audios] = [withOutput('image'), withOutput('video').filter((n) => !isControl(n)), withOutput('audio')]
  const look = (node.type === 'image' || node.type === 'video') && !node.data.op ? directionPrompt(nodeDirection(node).direction, node.type === 'video' ? takeSeconds(node) : undefined) : ''
  return {
    prompt: [...texts, resolveMarks(node, images).trim(), look].filter(Boolean).join('\n'),
    images: images.map((n) => currentOutput(n)!),
    videos: videos.map((n) => currentOutput(n)!),
    audios: audios.map((n) => currentOutput(n)!),
    names: { image: images.map((n) => n.data.name), video: videos.map((n) => n.data.name), audio: audios.map((n) => n.data.name) },
    ...(control ? { control: currentOutput(control)! } : {}),
  }
}

export function resolveMentions(prompt: string, names: Inputs['names'], format: Record<'image' | 'video' | 'audio', (i: number) => string>): string {
  const all = (Object.keys(names) as ('image' | 'video' | 'audio')[]).flatMap((kind) => names[kind].map((name, i) => [name, format[kind](i)] as const))
  return all.sort((a, b) => b[0].length - a[0].length).reduce((text, [name, ref]) => text.split(`@${name}`).join(ref), prompt)
}

/** The prompt with each @mention written as the node's name, for a writing model that reads the names. */
function plain(inputs: Inputs): Inputs {
  const { names } = inputs
  return { ...inputs, prompt: resolveMentions(inputs.prompt, names, { image: (i) => names.image[i], video: (i) => names.video[i], audio: (i) => names.audio[i] }) }
}

const NONE = { image: () => '', video: () => '', audio: () => '' }

/** Mentions out of a prompt for a media model: a mentioned node is an input, its name is not part of the picture or sound. */
export const withoutNames = (prompt: string, names: Inputs['names']) => resolveMentions(prompt, names, NONE).replace(/[ \t]{2,}/g, ' ').replace(/ *\n */g, '\n').trim()

const bare = (inputs: Inputs): Inputs => ({ ...inputs, prompt: withoutNames(inputs.prompt, inputs.names) })

const NATURAL_REFS = { image: (i: number) => `image ${i + 1}`, video: (i: number) => `video ${i + 1}`, audio: (i: number) => `audio ${i + 1}` }
const QWEN_REFS = { ...NATURAL_REFS, image: (i: number) => `<image${i + 1}>` }
/** MiniMax H3 diffusion model files: video LoRAs chain after each loader of one. */
export const isH3 = (file: string) => file.includes('minimax_h3')

const H3_REFS = { image: (i: number) => `<Picture ${i + 1}>`, video: (i: number) => `<Video ${i + 1}>`, audio: (i: number) => `<Audio ${i + 1}>` }

const KEEP_BACKGROUND = 'Keep the original background unchanged.'

async function imageGraph(node: NodeOf<'image'>, inputs: Inputs, loras: LoraPick[]): Promise<Built> {
  const { model, settings } = node.data
  if (settings.background === 'keep' && inputs.images.length) inputs = { ...inputs, prompt: `${inputs.prompt}\n${KEEP_BACKGROUND}` }
  const [width, height] = imageSize(settings)
  const [source, second, ...extra] = inputs.images
  const action = customOf(model)
  if (action === 'edit') {
    if (!source) throw new Error(t('customWorkflows.needsImages'))
    return customModel(model, {
      image: annotated(source), image2: second && annotated(second), prompt: resolveMentions(inputs.prompt, inputs.names, NATURAL_REFS), width, height, count: settings.count,
    }, (g, markers) => {
      if (extra.length) throw tooManyRefs()
      applySteps(g, settings.steps, markers.steps)
      chainLoras(g, loras, markers.unet)
    })
  }
  if (action === 'generate') {
    if (source) throw new Error(t('customWorkflows.takesNoImages'))
    return customModel(model, { prompt: bare(inputs).prompt, width, height, count: settings.count }, (g, markers) => {
      applySteps(g, settings.steps, markers.steps)
      chainLoras(g, loras, markers.unet)
    })
  }
  if (model === 'z-image-turbo') {
    const { graph: g, id } = await loadNamed('z-image-turbo-t2i.api.json', 'prompt', 'latent', 'sampler', 'save')
    g[id.prompt].inputs.text = bare(inputs).prompt
    Object.assign(g[id.latent].inputs, { width, height, batch_size: settings.count })
    Object.assign(g[id.sampler].inputs, { seed: seed(settings.seed), ...(settings.steps ? { steps: settings.steps } : {}) })
    return { graph: chainLoras(g, loras), result: id.save }
  }
  const steps = settings.steps ?? STEPS[model][settings.quality] ?? STEPS[model].standard
  const [image, ...refs] = inputs.images
  const { graph, result, id } = image
    ? await editGraph(image, resolveMentions(inputs.prompt, inputs.names, QWEN_REFS), refs, [width, height], settings.count)
    : await t2iGraph(inputs.prompt, [width, height], settings.count)
  Object.assign(graph[id.sampler].inputs, { seed: seed(settings.seed), steps })
  return { graph: chainLoras(graph, loras), result }
}

export const REF_GRAPH = 'r2v-minimax-h3.api.json'

const MAX_REF_CLIPS = 3

async function referenceGraph(inputs: Inputs, width: number, height: number, duration: number, turbo: boolean, custom: { model: string; loras: LoraPick[] } | null = null): Promise<Built> {
  if (custom) {
    const values: CustomValues = { prompt: resolveMentions(inputs.prompt, inputs.names, NATURAL_REFS), width, height, seconds: duration }
    const slots = modelOf(custom.model)?.refs
    for (const [kind, srcs] of [['image', inputs.images], ['video', inputs.videos], ['audio', inputs.audios]] as const) {
      srcs.slice(0, slots?.[kind] ?? SLOT_MARKERS[kind].length).forEach((src, i) => { values[SLOT_MARKERS[kind][i]] = annotated(src) })
    }
    return customModel(custom.model, values, (g, markers) => chainLoras(g, custom.loras, markers.unet))
  }
  const track = soundtrackIndex(inputs.prompt, inputs.names.audio)
  const sound = inputs.audios[track]
  if (sound) inputs = withoutAudio(inputs, track)
  const { graph: g, id } = await loadNamed(REF_GRAPH, 'prompt', 'seconds', 'seed', 'turbo', 'guider', 'audioVae', 'video', 'save')
  const cond = g[id.prompt].inputs
  const tags: string[] = []
  const shown = inputs.images.slice(0, MAX_REF_IMAGES)
  const slot = collageSlot(shown.length)
  shown.slice(0, slot < 0 ? shown.length : DIRECT_REFS).forEach((src, i) => {
    g[`ri${i}`] = { class_type: 'LoadImage', inputs: { image: annotated(src) } }
    cond[`ref_images.ref_image_${i}`] = [`ri${i}`, 0]
    tags.push(`<Picture ${i + 1}>`)
  })
  if (slot >= 0) {
    cond[`ref_images.ref_image_${slot}`] = refCollage(g, shown.slice(DIRECT_REFS))
    tags.push(`<Picture ${slot + 1}> (a collage of ${shown.length - DIRECT_REFS} more reference images)`)
  }
  const clips = inputs.videos.slice(0, MAX_REF_CLIPS)
  clips.forEach((src, i) => {
    g[`rv${i}`] = { class_type: 'LoadVideo', inputs: { file: annotated(src) } }
    g[`rc${i}`] = { class_type: 'GetVideoComponents', inputs: { video: [`rv${i}`, 0] } }
    cond[`ref_videos.ref_video_${i}`] = [`rc${i}`, 0]
    cond[`ref_video_audios.ref_video_audio_${i}`] = [`rc${i}`, 1]
    tags.push(`<Video ${i + 1}>`)
  })
  inputs.audios.slice(0, MAX_REF_CLIPS).forEach((src, i) => {
    g[`ra${i}`] = { class_type: 'LoadAudio', inputs: { audio: annotated(src) } }
    cond[`ref_audios.ref_audio_${i}`] = [`ra${i}`, 0]
    tags.push(`<Audio ${clips.length + i + 1}>`)
  })
  const text = resolveMentions(inputs.prompt, inputs.names, { ...H3_REFS, image: (i) => refTag(i, shown.length), audio: (i) => `<Audio ${clips.length + i + 1}>` })
  const prompt = tags.length && !/<(Picture|Video|Audio) \d+>/.test(text) ? `${text}\nReferences: ${tags.join(', ')}.` : text
  Object.assign(cond, { prompt, width, height })
  g[id.seconds].inputs.value = duration
  g[id.seed].inputs.noise_seed = seed()
  g[id.turbo].inputs.value = turbo
  if (sound) withSoundtrack(g, id, sound, duration)
  return { graph: g, result: id.save }
}

async function songTake(mode: VideoMode, inputs: Inputs, width: number, height: number, turbo: boolean): Promise<Built | null> {
  const talking = mode === 'talking'
  if (!talking && mode !== 'reference' && mode !== 'audioRef') return null
  const track = talking ? 0 : soundtrackIndex(inputs.prompt, inputs.names.audio)
  const song = inputs.audios[track]
  if (!song || (await mediaInfo(song)).duration <= SINGLE_TAKE + 0.1) return null
  const rest = talking ? inputs : withoutAudio(inputs, track)
  const images = mode === 'audioRef' ? [] : inputs.images.slice(0, 9)
  const text = resolveMentions(rest.prompt, rest.names, { ...H3_REFS, video: (i) => rest.names.video[i], audio: () => SOUNDTRACK })
  return longTake(await takePlan({
    prompt: talking ? [TALK, text].filter(Boolean).join('\n') : `${text}\n${KEEP}`,
    width, height, turbo, first: talking ? images[0] : undefined, refs: images, song,
  }))
}

function withoutAudio(inputs: Inputs, at: number): Inputs {
  const keep = <T>(list: T[]) => list.filter((_, i) => i !== at)
  return {
    ...inputs,
    prompt: inputs.prompt.split(`@${inputs.names.audio[at]}`).join(SOUNDTRACK),
    audios: keep(inputs.audios),
    names: { ...inputs.names, audio: keep(inputs.names.audio) },
  }
}

async function videoGraph(node: NodeOf<'video'>, inputs: Inputs, loras: LoraPick[]): Promise<Built> {
  const { settings } = node.data
  const mode = effectiveMode(settings.mode, { images: inputs.images.length, videos: inputs.videos.length, audios: inputs.audios.length }, modelOf(node.data.model)?.modes)
  const onFrame = ['image', 'frames', 'talking'].includes(mode) && inputs.images.length > 0
  const follow = onFrame ? imageDims(inputs.images[0]) : settings.ratio === AUTO_RATIO && inputs.videos.length ? videoDims(inputs.videos[0]) : null
  const [width, height] = settings.size ?? videoSize(follow ? await follow.then(([w, h]) => w / h) : ratioOf(settings.ratio), settings.resolution)
  const turbo = settings.quality === 'fast'
  const [min, max] = settings.oneTake ? [5, ONE_PASS_MAX] : durationsOf(node.data.model)
  const shots = activeShots(settings.shots, mode)
  const problem = shots.length ? shotsProblem(shots, max) : null
  if (problem) throw new Error(problem)
  const duration = Math.min(max, Math.max(min, shots.length ? shotsTotal(shots) : settings.duration))
  const [first, last = null] = mode === 'text' ? [] : inputs.images
  const effect = materialOf(settings.effect)?.prompt
  inputs = { ...inputs, prompt: camerasDeferred(mode) ? stripCameras(inputs.prompt) : await withCameras(inputs.prompt, settings.cameras ?? []) }
  if (settings.attachment) inputs = { ...inputs, prompt: await attachedPrompt(inputs.prompt, settings.attachment) }
  if (effect) inputs = { ...inputs, prompt: `${inputs.prompt}\nEffect: ${effect}.` }
  if (shots.length) inputs = { ...inputs, prompt: shotPrompt(inputs.prompt, shots) }
  const draft = settings.finalOf ? upstream(node.id).find((n) => n.id === settings.finalOf) : undefined
  if (draft) inputs = { ...inputs, prompt: `${inputs.prompt}
@${draft.data.name} ${toolPrompt('final', FINAL_NOTE)}`.trim() }
  if (mode === 'keyframes') {
    const resolve = (text: string) => bare({ ...inputs, prompt: text }).prompt
    return keyframeTakes(keyframeSlots(node), settings.duration, bare(inputs).prompt, resolve, settings.resolution, turbo)
  }
  const action = customOf(node.data.model)
  const ref = action === 'refVideo' ? { model: node.data.model, loras } : null
  if (settings.tail !== undefined && inputs.videos.length && !action) {
    const [w, h] = await videoDims(inputs.videos[0])
    const [tw, th] = videoSize(w / h, settings.resolution)
    return takeGraph({
      prompt: resolveMentions(inputs.prompt, inputs.names, H3_REFS), width: tw, height: th, turbo, refs: inputs.images.slice(0, 9),
      frames: alignFrames(OVERLAP + Math.round(duration * FPS)), tail: { video: inputs.videos[0], from: settings.tail, sound: true },
    })
  }
  const song = action ? null : await songTake(mode, inputs, width, height, turbo)
  if (song) return song
  if (mode === 'reference') return referenceGraph(inputs, width, height, duration, turbo, ref)
  if (mode === 'imageRef') return referenceGraph({ ...inputs, videos: [], audios: [] }, width, height, duration, turbo, ref)
  if (mode === 'videoRef') return referenceGraph({ ...inputs, images: [], audios: [] }, width, height, duration, turbo, ref)
  if (mode === 'audioRef') return referenceGraph({ ...inputs, images: [], videos: [] }, width, height, duration, turbo, ref)
  if (action && modelOf(node.data.model)?.modes?.includes(mode) === false) throw new Error(t('customWorkflows.wrongMode', t(`gen.mode.${mode}`)))
  inputs = bare(inputs)
  const withLoras: Adapt = (g, markers) => { chainLoras(g, loras, markers.unet) }
  if (action === 'video') return customModel(node.data.model, { prompt: inputs.prompt, width, height, seconds: duration }, withLoras)
  if (action === 'animate') {
    return customModel(node.data.model, { image: annotated(first!), last: mode === 'frames' && last ? annotated(last) : undefined, prompt: inputs.prompt, width, height, seconds: duration }, withLoras)
  }
  if (!first) {
    const { graph: g, id } = await loadNamed('t2v-minimax-h3.api.json', 'prompt', 'seconds', 'seed', 'turbo', 'save')
    Object.assign(g[id.prompt].inputs, { prompt: inputs.prompt, width, height })
    g[id.seconds].inputs.value = duration
    g[id.seed].inputs.noise_seed = seed()
    g[id.turbo].inputs.value = turbo
    return { graph: g, result: id.save }
  }
  const built = await i2vGraph(first, mode === 'frames' ? last : null, inputs.prompt, [width, height], duration, turbo)
  if (duration > SINGLE_TAKE) withContextWindows(built.graph)
  if (mode === 'talking') await withTalking(built, inputs.audios[0], [min, max])
  return { graph: built.graph, result: built.result }
}

const PAUSE = /<#([\d.]+)#>/g

export const EMOTIONS = ['Happy', 'Angry', 'Sad', 'Fear', 'Hate', 'Low', 'Surprise', 'Neutral']

const INDEX_TTS_SAMPLING = { do_sample: true, temperature: 0.8, top_p: 0.9, top_k: 30, num_beams: 3, repetition_penalty: 10, length_penalty: 0, max_mel_tokens: 1815, max_tokens_per_sentence: 120 }

const kokoroLang = (text: string, voice: string) => (KANA.test(text) ? 'Japanese' : HAN.test(text) ? 'Mandarin Chinese' : voice.startsWith('b') ? 'English (British)' : 'English')

const speechText = (inputs: Inputs, pause: string, tags = false) => resolveMentions(
  fillerTags(inputs.prompt.replace(PAUSE, pause), tags),
  inputs.names,
  { image: () => '', video: () => '', audio: () => '' },
).replace(/[ \t]{2,}/g, ' ').trim()

export const voiceReference = (node: NodeOf<'audio'>, inputs: Inputs) => inputs.audios[0] ?? node.data.settings.voiceRef

export async function speechGraph(model: string, text: string, settings: SpeechSettings, reference?: string): Promise<Built> {
  const standIn = model === 'kokoro' ? await kokoroStandIn(text, settings.voice) : null
  // a clone model that cannot read the language hands the line, with the same voice sample, to one that can
  const reader = readsInstead(model, text) ?? model
  const built = await (standIn ? voiceGraph(standIn.model, text, { ...settings, voiceRef: undefined }, standIn.reference) : voiceGraph(reader, text, settings, reference))
  withPitch(built.graph, built.result, settings.pitch ?? 0)
  withEffects(built.graph, built.result, settings.modify, settings.soundEffect)
  withVolume(built.graph, built.result, settings.volume ?? 1)
  return built
}

async function voiceGraph(model: string, text: string, settings: SpeechSettings, reference?: string): Promise<Built> {
  if (model === 'cosyvoice') {
    const g = structuredClone(SPEECH_GRAPHS[COSYVOICE])
    g.c1.inputs.audio = annotated(reference!)
    Object.assign(g.c3.inputs, { text, speed: settings.speed ?? 1, seed: seed() })
    const instruct = cosyInstruct(settings)
    if (instruct) g.c3 = { class_type: 'FL_CosyVoice3_Instruct2', inputs: { ...g.c3.inputs, instruct_text: instruct } }
    return { graph: g, result: 'c4' }
  }
  if (model === 'index-tts') {
    const { graph: g, id } = await loadNamed('voice-clone-indextts.api.json', 'voice', 'prompt', 'save')
    g[id.voice].inputs.audio = annotated(reference!)
    Object.assign(g[id.prompt].inputs, { text, seed: seed() })
    if ((settings.speed ?? 1) !== 1 || settings.stability !== undefined) {
      const sampling = { ...INDEX_TTS_SAMPLING, speech_speed: settings.speed ?? 1, ...(settings.stability !== undefined && { temperature: indexTemperature(settings.stability) }) }
      g[id.prompt] = { ...g[id.prompt], class_type: 'easy indexTTSGenerate', inputs: { ...g[id.prompt].inputs, ...sampling } }
    }
    if (settings.emotion) {
      const weights = Object.fromEntries(EMOTIONS.map((e) => [e, e === settings.emotion ? settings.intensity ?? 0.8 : 0]))
      g.emotion = { class_type: 'easy indexTTSEmotionVector', inputs: { reference_audio: [id.voice, 0], voice_name: '', use_random: false, ...weights } }
      g[id.prompt].inputs.emotions = ['emotion', 0]
    }
    return { graph: g, result: id.save }
  }
  const { graph: g, id } = await loadNamed('speech-kokoro.api.json', 'voice', 'prompt', 'save')
  const voice = settings.voice ?? VOICES[0]
  g[id.voice].inputs.speaker_name = voice
  Object.assign(g[id.prompt].inputs, { text, speed: settings.speed ?? 1, lang: kokoroLang(text, voice) })
  return { graph: g, result: id.save }
}

function customAudio(node: NodeOf<'audio'>, inputs: Inputs): Promise<Built> | null {
  const { model, settings } = node.data
  const action = customOf(model)
  if (action === 'speech') return customModel(model, { prompt: speechText(inputs, '… ') })
  if (action === 'clone') return customModel(model, { audio: annotated(voiceReference(node, inputs)!), prompt: speechText(inputs, '… ') })
  const prompt = bare(inputs).prompt
  if (action === 'sfx') return customModel(model, { prompt, seconds: Math.min(settings.duration, 47) })
  if (action === 'music') return customModel(model, { prompt, lyrics: settings.lyrics ?? '', seconds: settings.duration })
  return null
}

async function audioGraph(node: NodeOf<'audio'>, inputs: Inputs): Promise<Built> {
  const { model, settings } = node.data
  const custom = customAudio(node, inputs)
  if (custom) return custom
  // IndexTTS has no pause tag: it read ' -1.5s- ' aloud as '负1.5秒', so a pause is an ellipsis like on the other models
  if (model === 'index-tts') return speechGraph(model, await spokenLine(speechText(inputs, '… ')), settings, voiceReference(node, inputs))
  if (model === 'cosyvoice') return speechGraph(model, await spokenLine(speechText(inputs, '… ', true)), settings, voiceReference(node, inputs))
  if (model === 'kokoro') return speechGraph(model, await spokenLine(speechText(inputs, '… ')), settings)
  inputs = bare(inputs)
  inputs = { ...inputs, prompt: await withPictureMood(inputs.prompt, inputs.images) }
  if (model === 'stable-audio') {
    const { graph: g, id } = await loadNamed('sfx-stable-audio.api.json', 'prompt', 'latent', 'sampler', 'save')
    g[id.prompt].inputs.text = inputs.prompt
    g[id.latent].inputs.seconds = Math.min(settings.duration, 47)
    g[id.sampler].inputs.seed = seed()
    withLoudness(g, id.save, SFX_LEVEL_DB)
    return { graph: g, result: id.save }
  }
  const { graph: g, id } = await loadNamed('music-ace-step.api.json', 'prompt', 'latent', 'sampler', 'save')
  g[id.prompt].inputs.tags = inputs.prompt
  g[id.prompt].inputs.lyrics = settings.lyrics ?? ''
  g[id.latent].inputs.seconds = settings.duration
  g[id.sampler].inputs.seed = seed()
  withLoudness(g, id.save, MUSIC_LEVEL_DB)
  return { graph: g, result: id.save }
}

function withSeed(built: Built, fixed?: number): Built {
  if (fixed === undefined || fixed < 0) return built
  for (const n of Object.values(built.graph)) if (typeof n.inputs.noise_seed === 'number') n.inputs.noise_seed = fixed
  return built
}

export function writes(node: ReelNode): boolean {
  return (node.type === 'text' || node.type === 'script') && !node.data.op
}

/** `job`: the node's job id, under which the server keeps the request running if the page goes away. */
export async function write(node: ReelNode, job = ''): Promise<string> {
  const inputs = gatherInputs(node)
  if (node.type === 'script' && inputs.videos.length) return shotListFrom(inputs.videos[0], scriptSystem(node.data.settings.preset), plain(inputs).prompt, job)
  if (node.type !== 'script') {
    const [prompt, images] = await withVideoFrames(plain(inputs).prompt, inputs.images, inputs.videos)
    return ask(prompt, WRITER_SYSTEM, images, job)
  }
  const cast = upstream(node.id)
    .filter((n): n is NodeOf<'image'> => isKind(n, 'image') && !!currentOutput(n))
    .flatMap((n, i) => (n.data.subject ? [`image ${i + 1} shows ${n.data.subject.kind} "${n.data.name}"`] : []))
  const note = cast.length ? `\n\nReference images: ${cast.join('; ')}. Use these exact names in the script.` : ''
  // a storyboard of a screenplay episode keeps to the screenplay's cast, which the node carries as data rather than in its prompt
  const assets = node.data.cast ? `\n${episodeAssets.replace('{assets}', node.data.cast).trim()}` : ''
  return ask(plain(inputs).prompt + assets + note, scriptSystem(node.data.settings.preset), inputs.images, job)
}

/** Tools that carry a clip on with the H3 base workflow use the LoRAs of the video node that made the clip. */
const CARRY_LORAS = ['extend', 'reshoot', 'subjectEdit', 'clipEdit']

function sourceLoras(node: ReelNode, inputs: Inputs): LoraPick[] {
  if (!node.data.op || !CARRY_LORAS.includes(node.data.op.type) || !inputs.videos.length) return []
  const source = upstream(node.id).find((n): n is NodeOf<'video'> => isKind(n, 'video') && !n.data.op && currentOutput(n) === inputs.videos[0])
  return source && takesLoras(source.data.model) && !customOf(source.data.model) ? source.data.settings.loras ?? [] : []
}

export function buildGraph(node: ReelNode, take = 0): Promise<Built> {
  if (hostsAction(node)) return nodeBuilt(node)
  const inputs = gatherInputs(node)
  if (node.data.op) {
    const loras = sourceLoras(node, inputs)
    const extra = withoutNames(node.data.prompt, inputs.names)
    return opGraph(node.data.op, inputs, extra, node).then((built) => {
      if (!loras.length) return built
      return built.chain ? { ...built, chain: { ...built.chain, loras } } : { ...built, graph: chainLorasOn(built.graph, loras, isH3) }
    })
  }
  const palette = nodeDirection(node).direction.palette
  if (node.type === 'video') {
    const fixed = node.data.settings.seed
    const seeded = fixed !== undefined && fixed >= 0 ? (fixed + take) % 2 ** 31 : undefined
    const loras = stackLoras(nodeStyle(node), node.data.settings.loras, node.data.model)
    const custom = !!customOf(node.data.model)
    return videoGraph(node, inputs, loras).then((built) => {
      const own = custom || built.chain ? built : { ...built, graph: chainLorasOn(built.graph, loras, isH3) }
      return withSeed(withPaletteGrade(inputs.control && !own.chain ? withControl(own, inputs.control, node.data.settings.controlStrength) : own, palette), seeded)
    })
  }
  if (node.type === 'audio') return audioGraph(node, inputs)
  const image = node as NodeOf<'image'>
  const loras = stackLoras(nodeStyle(image), image.data.settings.loras, image.data.model)
  return imageGraph(image, inputs.images.length ? inputs : bare(inputs), loras).then((built) => finishImage(withPaletteGrade(built, palette), image.data.settings))
}

export function inputKey(node: ReelNode): string {
  const { model, settings, op } = node.data
  const timeline = isEdit(node) ? node.data.timeline : undefined
  const inputs = gatherInputs(node)
  const { prompt, images, videos, audios, control } = inputs
  const carried = sourceLoras(node, inputs)
  const hosted = hostsAction(node) ? [node.data.values, ...(node.type === 'custom' ? [node.data.action, node.data.bind] : [])] : []
  return JSON.stringify([
    { prompt, images, videos, audios, control }, model, settings, op, timeline?.clips, timeline?.texts, timeline?.subtitles, ...(carried.length ? [carried] : []), ...hosted,
  ])
}

export function graphFor(node: ReelNode, model = node.data.model): string {
  const def = modelOf(model)
  const graphs = def?.graphs
  if (!graphs?.length || node.data.op) return ''
  const { images, videos, audios } = gatherInputs(node)
  if (node.type === 'image') return graphs[Math.min(graphs.length - 1, images.length ? 1 : 0)]
  if (node.type !== 'video') return graphs[0]
  return modeGraph(effectiveMode(node.data.settings.mode, { images: images.length, videos: videos.length, audios: audios.length }, def?.modes), graphs)
}

export function modeGraph(mode: VideoMode, graphs: string[]): string {
  return ['reference', 'imageRef', 'videoRef', 'audioRef'].includes(mode) ? REF_GRAPH : graphs[mode === 'text' ? 0 : 1]
}

export const notInstalled = (node: ReelNode, model = node.data.model) => missingIn(graphFor(node, model))

export type Need = 'prompt' | 'image' | 'promptOrImage' | 'media' | 'promptOrMedia'

export function missingInput(node: ReelNode): Need | null {
  const inputs = gatherInputs(node)
  const own = node.type === 'video' && camerasDeferred(node.data.settings.mode) ? stripCameras(node.data.prompt) : node.data.prompt.trim()
  const typed = !!own || upstream(node.id).some((n) => carriesText(n) && textOf(n).trim())
  const media = inputs.images.length + inputs.videos.length + inputs.audios.length > 0
  const { op } = node.data
  if (hostsAction(node)) return nodeNeed(node)
  if (node.type === 'script') return typed || inputs.videos.length ? null : 'prompt'
  if (node.type === 'text') return typed ? null : 'prompt'
  if (op) return opMissing(op, inputs, typed)
  if (node.type === 'video') return typed || media ? null : 'promptOrMedia'
  if (node.type === 'image' && customOf(node.data.model) === 'edit' && !inputs.images.length) return 'image'
  if (node.type === 'image') return typed || inputs.images.length ? null : 'promptOrMedia'
  if (node.type === 'audio' && CLONE_MODELS.includes(likeOf(node.data.model)) && !voiceReference(node, inputs)) return 'media'
  const pictured = node.type === 'audio' && SCORED.includes(likeOf(node.data.model)) && inputs.images.length > 0
  return typed || pictured ? null : 'prompt'
}

export function canGenerate(node: ReelNode): boolean {
  if (node.type === 'group' || node.type === 'memo' || node.type === 'style' || notInstalled(node).length) return false
  return !missingInput(node)
}
