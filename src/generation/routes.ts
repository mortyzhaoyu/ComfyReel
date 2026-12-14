import type { PromptGraph } from '../platform/comfy/api'
import { t } from '../platform/i18n'
import { checkWorkflow, markerRules, type CustomAction } from './customMarkers'
import { missingNeeds, needText, type Need } from './customNeeds'

export type RouteGroup = 'image' | 'video' | 'other'

/** A tool or feature and the workflow it runs on. `uses` is the custom feature whose files it can run (`own` when it is that feature's own tool),
 * absent when it always runs its built-in graph (`fixed` says why). `when` lists cases with extra needs; `needs: null` there means that case
 * always runs the built-in one. */
export interface Route {
  id: string
  group: RouteGroup
  builtin: string
  uses?: CustomAction
  own?: true
  needs?: Need[]
  when?: { case: string; needs: Need[] | null }[]
  fixed?: string
}

const QWEN_EDIT = 'Qwen Image 2.1 Edit'
const QWEN = 'Qwen Image 2.1'
const H3 = 'MiniMax H3'
const VACE = 'Wan 2.2 VACE + SAM 3.1'

const REF: Route['when'] = [{ case: 'ref', needs: ['image2'] }, { case: 'refs', needs: null }]
const MANY: Route['when'] = [{ case: 'several', needs: ['batch'] }]

export const ROUTES: Route[] = [
  { id: 'cutout', group: 'image', builtin: 'BiRefNet', uses: 'cutout', own: true },
  { id: 'upscale', group: 'image', builtin: '4x-UltraSharp', uses: 'upscale', own: true },
  { id: 'erase', group: 'image', builtin: 'LaMa', uses: 'erase', own: true },
  { id: 'eraseQwen', group: 'image', builtin: `${QWEN_EDIT} + LaMa`, uses: 'edit', when: MANY },
  { id: 'angles', group: 'image', builtin: `${QWEN_EDIT} + camera-angle LoRA`, uses: 'angles', own: true },
  { id: 'outpaint', group: 'image', builtin: QWEN_EDIT, uses: 'outpaint', own: true, when: [{ case: 'several', needs: ['count'] }] },
  { id: 'layers', group: 'image', builtin: 'Qwen Image Layered', uses: 'layers', own: true },
  { id: 'vectorize', group: 'image', builtin: 'Unlimited SVG', uses: 'vectorize', own: true },
  { id: 'inpaint', group: 'image', builtin: QWEN_EDIT, uses: 'edit', when: [...REF, ...MANY] },
  { id: 'element', group: 'image', builtin: QWEN_EDIT, uses: 'edit', when: REF },
  { id: 'relight', group: 'image', builtin: QWEN_EDIT, uses: 'edit', when: [{ case: 'ref', needs: ['image2'] }] },
  { id: 'mood', group: 'image', builtin: QWEN_EDIT, uses: 'edit', when: [...REF, ...MANY] },
  { id: 'mockup', group: 'image', builtin: QWEN_EDIT, uses: 'edit' },
  { id: 'text', group: 'image', builtin: QWEN_EDIT, uses: 'edit' },
  { id: 'panorama', group: 'image', builtin: QWEN_EDIT, uses: 'edit', needs: ['size', 'sampler'] },
  { id: 'directorRender', group: 'image', builtin: QWEN_EDIT, fixed: 'prompt' },
  { id: 'panoramaText', group: 'image', builtin: QWEN, uses: 'generate', needs: ['sampler'] },
  { id: 'scene', group: 'image', builtin: QWEN_EDIT, uses: 'edit', needs: ['size'] },
  { id: 'sceneText', group: 'image', builtin: QWEN, uses: 'generate' },
  { id: 'videoUpscale', group: 'video', builtin: '4x-UltraSharp', uses: 'videoUpscale', own: true },
  { id: 'removeObject', group: 'video', builtin: 'LTX 2.3 + SAM 3.1', uses: 'removeObject', own: true },
  { id: 'removeSubtitles', group: 'video', builtin: 'LTX 2.3', uses: 'removeSubtitles', own: true, when: [{ case: 'boxes', needs: null }] },
  { id: 'final', group: 'video', builtin: H3, fixed: 'model' },
  { id: 'extend', group: 'video', builtin: H3, fixed: 'guides' },
  { id: 'reshoot', group: 'video', builtin: H3, fixed: 'guides' },
  { id: 'subjectRemove', group: 'video', builtin: 'LTX 2.3 + SAM 3.1', fixed: 'marks' },
  { id: 'firstFrame', group: 'video', builtin: QWEN_EDIT, uses: 'edit' },
  { id: 'subjectModify', group: 'video', builtin: `${VACE} · ${H3}`, uses: 'applyEdit', own: true },
  { id: 'subject', group: 'video', builtin: VACE, fixed: 'graph' },
  { id: 'switch', group: 'video', builtin: VACE, fixed: 'graph' },
  { id: 'matting', group: 'video', builtin: 'SAM 3.1 + BiRefNet', fixed: 'graph' },
  { id: 'motion', group: 'video', builtin: 'Depth Anything 3 / SDPose', fixed: 'graph' },
  { id: 'separate', group: 'video', builtin: 'HDemucs / SAM Audio', fixed: 'graph' },
  { id: 'subjectViews', group: 'other', builtin: QWEN_EDIT, uses: 'edit', when: [{ case: 'views', needs: ['fanout'] }] },
  { id: 'charCreate', group: 'other', builtin: QWEN, uses: 'generate' },
  { id: 'charCreateRef', group: 'other', builtin: QWEN_EDIT, uses: 'edit', needs: ['size'] },
  { id: 'charEdit', group: 'other', builtin: QWEN_EDIT, uses: 'edit', when: [{ case: 'ref', needs: ['image2'] }, { case: 'sheet', needs: ['size'] }] },
  { id: 'titleCard', group: 'other', builtin: QWEN_EDIT, uses: 'edit', when: REF },
  { id: 'titleMotion', group: 'other', builtin: H3, uses: 'animate', when: [{ case: 'footage', needs: ['last'] }, { case: 'noFootage', needs: ['!last'] }] },
  { id: 'longVideo', group: 'other', builtin: H3, fixed: 'guides' },
  { id: 'script', group: 'other', builtin: 'ComfyReel Agent', fixed: 'agent' },
]

/** The workflow picked for a tool: the file, and its graph once read. */
export interface Own { file: string; graph?: PromptGraph }

export interface RouteStatus {
  /** The custom workflow that runs, null when the built-in one does. */
  file: string | null
  /** The picked custom workflow has errors. */
  broken?: true
  /** Why the picked custom workflow is not used at all. */
  missing: Need[]
  /** Cases that run the built-in workflow although a custom one is used otherwise. */
  cases: { case: string; missing: Need[] }[]
}

export function routeStatus(route: Route, own?: Own): RouteStatus {
  const action = route.uses
  const graph = own?.graph
  if (!action || !own || !graph) return { file: null, missing: [], cases: [] }
  const { markers, errors } = checkWorkflow(graph, action)
  if (errors.length) return { file: null, broken: true, missing: [], cases: [] }
  const missing = missingNeeds(graph, markers, route.needs ?? [])
  if (missing.length) return { file: null, missing, cases: [] }
  const cases = (route.when ?? []).flatMap((w) => {
    const lacks = w.needs ? missingNeeds(graph, markers, w.needs) : []
    return !w.needs || lacks.length ? [{ case: w.case, missing: lacks }] : []
  })
  return { file: own.file, missing: [], cases }
}

const nameOf = (route: Route) => t(`customWorkflows.tool.${route.id}`)
const fileName = (file: string) => file.replace(/\.json$/, '')
const needsText = (needs: Need[]) => needs.map(needText).join(', ')

export interface RouteRow { id: string; group: RouteGroup; name: string; workflow: string; custom: boolean; notes: string[] }

export function describeRoute(route: Route, own?: Own): RouteRow {
  const row = { id: route.id, group: route.group, name: nameOf(route) }
  const builtIn = t('customWorkflows.builtInName', route.builtin)
  if (route.fixed) return { ...row, workflow: builtIn, custom: false, notes: [t(`customWorkflows.fixed.${route.fixed}`)] }
  const status = routeStatus(route, own)
  const assigned = own?.file
  if (!status.file) {
    const notes = !assigned ? [] : status.broken ? [t('customWorkflows.brokenNote', fileName(assigned))] : [t('customWorkflows.fallsBack', fileName(assigned), needsText(status.missing))]
    return { ...row, workflow: builtIn, custom: false, notes }
  }
  const notes = status.cases.map((c) => t(c.missing.length ? 'customWorkflows.caseLacks' : 'customWorkflows.caseBuiltIn', t(`customWorkflows.when.${c.case}`), needsText(c.missing)))
  return { ...row, workflow: t('customWorkflows.customName', fileName(status.file)), custom: true, notes }
}

const BASES: CustomAction[] = ['generate', 'edit', 'animate']

export function rulesText(): string {
  const follow = BASES.map((a) => `- ${a}: ${ROUTES.filter((r) => r.uses === a).map(nameOf).join(', ')}`).join('\n')
  return [
    markerRules(),
    `Tools built on a base feature can run one of its files too, besides the nodes that pick them as models:\n${follow}\n` +
      'Such a tool runs its built-in workflow until a file is picked for it (custom_workflow action assign with tool and file; file "" goes back to the built-in one). ' +
      'They fill @prompt with their own instruction text, @image with their input image, @image2 with a reference and @size with their output size, ' +
      'and add their own steps after @save (resizing, cutout, compositing a masked area back, the panorama seam fix). Several results use @count, ' +
      'the batch_size of @size, or one copy of the @prompt branch per result. When a tool needs something the workflow lacks ' +
      '(@size, @image2, @last, @seconds, a KSampler -> VAEDecode -> @save chain for the panorama seam fix, a video input on @save to join clips), ' +
      'that run uses the built-in workflow instead. custom_workflow action list shows which workflow every tool uses now and why.',
  ].join('\n\n')
}
