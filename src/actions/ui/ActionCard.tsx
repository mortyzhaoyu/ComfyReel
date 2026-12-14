import { ParamsForm } from '../../actionkit/ParamsForm'
import { useReel, type ReelNode } from '../../canvas/store'
import { t } from '../../platform/i18n'
import { isActionOp, opAction } from '../ops'
import { actionById, refId } from '../store'
import { ACTION_UI } from './controls'
import { MaskPaint } from './NodeParts'

export function ActionCard({ node }: { node: ReelNode }) {
  const op = node.data.op
  const def = opAction(op)
  if (!isActionOp(op)) return null
  if (!def) return <p className="cr-notice is-warn">{t('actions.gone')}</p>
  return (
    <div className="cr-act-form nodrag nopan nowheel">
      <MaskPaint host={node} def={def} />
      <ParamsForm io={def.io} values={op.values} onChange={(values) => useReel.getState().patch(node.id, { op: { ...op, values } })} t={t} ui={ACTION_UI} />
    </div>
  )
}

export function ModelParams({ node }: { node: ReelNode }) {
  const def = actionById(refId(node.data.model))
  if (!def) return <p className="cr-notice is-warn">{t('actions.gone')}</p>
  const shown = def.io.inputs.some((it) => it.kind === 'param' || (it.kind === 'text' && !it.prompt))
  return (
    <section className="cr-act-form">
      <h4>{def.name}</h4>
      {shown ? <ParamsForm io={def.io} values={node.data.values ?? {}} onChange={(values) => useReel.getState().patch(node.id, { values })} t={t} ui={ACTION_UI} />
        : <small className="cr-workflows-hint">{t('actions.noParams')}</small>}
    </section>
  )
}
