import { useRef, useState } from 'react'

import { t } from '../../platform/i18n'
import { notInstalled } from '../generate'
import { useWorkflowConfig } from '../customWorkflows'
import { actionModels, customModels, modelOf, MODELS, useModelsChecked, type ModelDef } from '../models'
import { useActions } from '../../actions/store'
import { switchModel } from '../modelSwitch'
import { modelBlock } from '../refs'
import { useReel, type ReelNode } from '../../canvas/store'
import { IconChevron, IconSpark } from '../../ui/icons'
import { Popover } from '../../ui/Popover'

const eta = (s: number) => (s >= 60 ? `${Math.round(s / 60)}min` : `${s}s`)

interface MenuProps {
  list: ModelDef[]
  value: string
  missing: (id: string) => string[]
  blocked?: (id: string) => string | null
  onPick: (id: string) => void
}

export function ModelMenu({ list, value, missing: missingOf, blocked: blockedOf = () => null, onPick }: MenuProps) {
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const checked = useModelsChecked()
  const model = modelOf(value)
  return (
    <>
      <button ref={ref} className={`cr-gen-pick${open ? ' is-open' : ''}`} title={model?.label ?? t('gen.noModel')} onClick={() => setOpen(!open)}>
        <IconSpark /><span className="cr-gen-pick-text">{model?.label ?? t('gen.noModel')}</span><IconChevron />
      </button>
      <Popover anchor={ref.current} open={open} onClose={() => setOpen(false)} className="cr-model-menu">
        {list.map((m) => {
          const missing = missingOf(m.id)
          const blocked = blockedOf(m.id)
          return (
            <button
              key={m.id}
              className={`cr-model-item${m.id === value ? ' is-active' : ''}`}
              disabled={!!missing.length || !!blocked}
              title={blocked ?? missing.join('\n')}
              onClick={() => {
                onPick(m.id)
                setOpen(false)
              }}
            >
              <span className="cr-model-icon"><IconSpark /></span>
              <span className="cr-model-text">
                <b>{m.label}</b><small>{m.desc}</small>
                {!checked && <small className="cr-model-missing">{t('models.checking')}</small>}
                {missing.length > 0 && <small className="cr-model-missing">{t('models.notInstalled', missing[0])}</small>}
                {blocked && !missing.length && <small className="cr-model-missing">{blocked}</small>}
              </span>
              {m.eta > 0 && <span className="cr-model-eta">{eta(m.eta)}</span>}
            </button>
          )
        })}
      </Popover>
    </>
  )
}

export function ModelPicker({ node }: { node: ReelNode }) {
  useWorkflowConfig((s) => s.files)
  useActions((s) => s.list)
  useReel((s) => s.edges)
  const list = [...MODELS.filter((m) => m.kind === node.type), ...customModels(node.type), ...actionModels(node.type)]
  return <ModelMenu list={list} value={node.data.model} missing={(id) => notInstalled(node, id)} blocked={(id) => modelBlock(node, id)} onPick={(id) => switchModel(node, id)} />
}
