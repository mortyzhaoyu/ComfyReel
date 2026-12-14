import { ACTION_BRUSH } from '../../mode'
import { part } from '../../ui/part'
import type { ToolDef } from '../../ui/tools'

const brush = () => import('../../../actions/ui/MaskBrush')

export default {
  modes: {
    [ACTION_BRUSH]: {
      bar: part(() => brush().then(({ BrushBar }) => BrushBar)),
      panel: part(() => brush().then(({ BrushPanel }) => BrushPanel)),
      layer: part(() => brush().then(({ BrushLayer }) => BrushLayer)),
    },
  },
} satisfies ToolDef
