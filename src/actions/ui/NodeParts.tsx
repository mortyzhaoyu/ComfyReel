import { isMediaKind, promptInput } from '../../actionkit/io'
import type { ActionDef, OutputKind } from '../../actionkit/types'
import { shownName } from '../../canvas/derive'
import { currentOutput, useReel, type NodeOf, type ReelNode } from '../../canvas/store'
import { download } from '../../platform/download'
import { t } from '../../platform/i18n'
import { AudioWave } from '../../nodes/AudioWave'
import { VideoPlayer } from '../../nodes/VideoPlayer'
import { IconBrush } from '../../tools/image/ui/maskIcons'
import { IconAction, IconDownload, IconPlus, IconTrash } from '../../ui/icons'
import { hostValues, openBrush, paintOn, setPainted } from '../brush'
import { maskInput, paintedMask } from '../mask'
import { feeds } from '../node'
import { pullable, pullOut } from '../pull'
import { useActions } from '../store'

function pickAction(node: ReelNode, def: ActionDef) {
  useReel.getState().patch(node.id, { action: def.id, name: def.name, nameKey: undefined, values: {}, bind: undefined, genKey: undefined })
}

export function ActionPicker({ node, gone }: { node: ReelNode; gone: boolean }) {
  const list = useActions((s) => s.list)
  return (
    <div className="cr-act-picker nodrag nowheel">
      <p className={gone ? 'cr-notice is-warn' : 'cr-act-hint'}>{t(gone ? 'actions.node.gone' : list.length ? 'actions.node.pick' : 'actions.node.none')}</p>
      {list.map((def) => (
        <button key={def.id} className="cr-menu-item" title={def.description} onClick={() => pickAction(node, def)}>
          <IconAction size={16} /><span>{def.name}</span>
        </button>
      ))}
      <button className="cr-act-link" onClick={() => useActions.setState({ open: true })}>{t('actions.manage')}</button>
    </div>
  )
}

export const useUpstream = (id: string) => useReel((s) => {
  const from = new Set(s.edges.filter((e) => e.target === id).map((e) => e.source))
  return s.nodes.filter((n) => from.has(n.id)).map((n) => `${n.id}:${n.data.outputs[n.data.current] ?? ''}:${n.data.text}`).join('\n')
})

export function MaskPaint({ host, def }: { host: ReelNode; def: ActionDef }) {
  const mask = maskInput(def)
  if (!mask) return null
  const painted = !!paintedMask(def, hostValues(host))
  const image = paintOn(host, def)
  return (
    <div className="cr-act-mask nodrag">
      <button className="cr-act-link" disabled={!image} title={image ? undefined : t('actions.mask.noImage')} onClick={() => openBrush(image!.id, def, host)}>
        <IconBrush size={14} />{t(painted ? 'actions.mask.repaint' : 'actions.mask.paint', mask.label)}
      </button>
      {painted && (
        <button className="cr-act-icon" title={t('actions.mask.clear')} aria-label={t('actions.mask.clear')} onClick={() => setPainted(host.id, def, null)}>
          <IconTrash size={14} />
        </button>
      )}
    </div>
  )
}

export function ActionInputs({ node, def }: { node: ReelNode; def: ActionDef }) {
  const prompt = promptInput(def.io)
  const rows = def.io.inputs.filter((it) => isMediaKind(it.kind) || (it.kind === 'text' && it !== prompt))
  const fed = feeds(node, def)
  const painted = paintedMask(def, node.data.values ?? {})?.[0].key
  const promptFrom = prompt && fed[prompt.key]
  if (!rows.length && !promptFrom) return null
  return (
    <>
      <ul className="cr-act-inputs">
        {promptFrom && <li><span>{prompt.label}</span><small>{shownName(promptFrom.data)}</small></li>}
        {rows.map((it) => {
          const from = fed[it.key]
          const shown = it.key === painted ? t('actions.mask.painted') : from ? shownName(from.data)
            : t(isMediaKind(it.kind) ? 'actions.node.connect' : 'actions.node.typed', t(`actionkit.kind.${it.kind}`))
          return (
            <li key={it.key} className={!from && it.key !== painted && it.required ? 'is-missing' : ''}>
              <span>{it.label}{it.required ? ' *' : ''}</span>
              <small>{shown}</small>
            </li>
          )
        })}
      </ul>
      <MaskPaint host={node} def={def} />
    </>
  )
}

const EXTENSIONS: [RegExp, OutputKind][] = [[/\.(png|jpe?g|webp|gif|bmp)$/i, 'image'], [/\.(mp4|webm|mov|mkv)$/i, 'video'], [/\.(wav|mp3|flac|ogg|m4a)$/i, 'audio']]

export function storedKind(src: string): OutputKind {
  if (!src.startsWith('/api/view?')) return 'text'
  const file = new URL(src, location.origin).searchParams.get('filename') ?? ''
  return EXTENSIONS.find(([pattern]) => pattern.test(file))?.[1] ?? 'model'
}

export function ResultView({ node, kind, src }: { node: ReelNode; kind: OutputKind; src: string }) {
  if (kind === 'image' || kind === 'images') return <img className="cr-act-media" src={src} loading="lazy" decoding="async" draggable={false} />
  if (kind === 'video') return <VideoPlayer id={node.id} src={src} selected={!!node.selected} onMeta={() => {}} />
  if (kind === 'audio') return <AudioWave node={node} src={src} tools={false} />
  if (kind === 'text') return <pre className="cr-act-text-out nodrag nowheel">{src}</pre>
  return (
    <button className="cr-act-file nodrag" onClick={() => download(src)}>
      <IconDownload size={16} />{new URL(src, location.origin).searchParams.get('filename') ?? src}
    </button>
  )
}

export function Extras({ node, def }: { node: NodeOf<'custom'>; def: ActionDef }) {
  const src = currentOutput(node)
  const extra = src ? node.data.extras?.[src] : undefined
  const rest = def.io.outputs.slice(1).filter((o) => extra?.[o.kind]?.length)
  if (!rest.length) return null
  return (
    <div className="cr-act-extras">
      {rest.map((o) => {
        const files = extra![o.kind]!
        const kind = o.kind
        return (
          <div key={o.node} className="cr-act-extra">
            <div className="cr-act-extra-head">
              <span>{o.label}</span>
              {pullable(kind) && (
                <button className="cr-act-icon nodrag" title={t('actions.node.pullOut')} aria-label={t('actions.node.pullOut')} onClick={() => pullOut(node.id, kind, o.label, files)}>
                  <IconPlus size={14} />
                </button>
              )}
            </div>
            <ResultView node={node} kind={o.kind} src={files[0]} />
          </div>
        )
      })}
    </div>
  )
}

export function PullPrimary({ node, def }: { node: NodeOf<'custom'>; def: ActionDef }) {
  const src = currentOutput(node)
  const out = def.io.outputs[0]
  const kind = out?.kind
  if (!src || !kind || !pullable(kind)) return null
  return (
    <button className="cr-act-icon nodrag" title={t('actions.node.pullOut')} aria-label={t('actions.node.pullOut')} onClick={() => pullOut(node.id, kind, out.label, [src])}>
      <IconPlus size={14} />
    </button>
  )
}
