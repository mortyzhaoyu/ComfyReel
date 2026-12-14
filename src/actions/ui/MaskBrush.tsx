import { useState } from 'react'

import { promptInput } from '../../actionkit/io'
import { isFormInput, ParamsForm } from '../../actionkit/ParamsForm'
import type { ActionValues } from '../../actionkit/types'
import { focusOn } from '../../canvas/focus'
import { t } from '../../platform/i18n'
import { uploadCanvas } from '../../platform/media'
import { maskOut, rasterize, useMask } from '../../tools/image/ui/maskEdit'
import { MaskBar } from '../../tools/image/ui/MaskBar'
import { MaskLayer } from '../../tools/image/ui/MaskLayer'
import { useTool } from '../../tools/mode'
import type { ToolProps } from '../../tools/ui/tools'
import { attempt } from '../../ui/Toast'
import { applyAction } from '../apply'
import { setPainted, useBrush } from '../brush'
import { maskInput, type Painted } from '../mask'
import { useActions } from '../store'
import { ACTION_UI } from './controls'

const useDef = () => {
  const action = useBrush((s) => s.action)
  return useActions((s) => s.list.find((a) => a.id === action))
}

export function BrushBar() {
  return <MaskBar tool="inpaint" name={useDef()?.name} />
}

export function BrushLayer({ src }: ToolProps) {
  return <MaskLayer src={src} tool="inpaint" from={useBrush((s) => s.strokes)} />
}

async function upload(): Promise<Painted | null> {
  const { w, h, strokes } = useMask.getState()
  if (!strokes.some((s) => !s.erase)) return null
  return { file: await uploadCanvas(maskOut(w, h, [rasterize(w, h, strokes)]), 'mask.png'), strokes }
}

export function BrushPanel({ node }: ToolProps) {
  const def = useDef()
  const host = useBrush((s) => s.host)
  const { busy, set } = useMask()
  const [values, setValues] = useState<ActionValues>({})
  const [prompt, setPrompt] = useState('')
  if (!def) return null
  const mask = maskInput(def)!
  const asks = promptInput(def.io)
  const ready = !busy && (!!host || !asks?.required || !!prompt.trim())
  const go = async () => {
    set({ busy: true })
    try {
      const painted = await upload()
      useTool.getState().close()
      if (host) {
        setPainted(host, def, painted)
        focusOn([host])
      } else applyAction(node, def, painted ? { ...values, [mask.key]: painted } : values, true, prompt)
    } finally {
      set({ busy: false })
    }
  }
  return (
    <div className="cr-me-prompt is-inpaint">
      <span className="cr-act-hint">{t('actions.mask.hint', mask.label)}</span>
      {!host && asks && <textarea rows={2} placeholder={asks.label} value={prompt} onChange={(e) => setPrompt(e.target.value)} />}
      {!host && def.io.inputs.some(isFormInput) && (
        <div className="cr-act-form"><ParamsForm io={def.io} values={values} onChange={setValues} t={t} ui={ACTION_UI} /></div>
      )}
      <footer>
        <span />
        <button className="cr-me-go" disabled={!ready} onClick={() => attempt(go())}>{busy ? <span className="cr-spinner cr-spinner-sm" /> : t(host ? 'actions.mask.use' : 'tools.generate')}</button>
      </footer>
    </div>
  )
}
