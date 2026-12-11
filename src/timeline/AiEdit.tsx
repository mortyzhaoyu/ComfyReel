import { useEffect, useRef, useState } from 'react'

import { openChat, sendMessage, toolName, useBot, type BotChat, type BotMessage } from '../agent/bot'
import { api } from '../platform/comfy/api'
import { t } from '../platform/i18n'
import { fill } from '../platform/prompt'
import { isEdit, nodeById, useReel, type EditNode, type ReelNode } from '../canvas/store'
import { IconArrowUp } from '../ui/icons'
import { PromptBox } from '../generation/ui/PromptBox'
import { AUTO_RATIO } from '../generation/models'
import { onComfyEvent } from '../platform/comfy/ws'
import { agentBusy, inputsBySlot, modeOf, paramsOf, slotIssue, type AiEditParams, type AiMode } from './aiModes'
import { AiModePicker, AiParamsPicker } from './AiPickers'
import { useEdit } from './editStore'
import type { Timeline } from './model'
import smartEdit from './prompts/smart-edit.md?raw'
import defaultSteps from './prompts/smart-edit-default.md?raw'
import skillSteps from './prompts/smart-edit-skill.md?raw'
import cutdownSteps from './prompts/smart-edit-cutdown.md?raw'
import interviewSteps from './prompts/smart-edit-interview.md?raw'
import trailerSteps from './prompts/smart-edit-trailer.md?raw'

const STEPS: Partial<Record<AiMode, string>> = { free: fill(defaultSteps), trailer: fill(trailerSteps), cutdown: fill(cutdownSteps), interview: fill(interviewSteps) }

/** Sets the cut's aspect or fit, on the open editor when it shows this cut, else on the saved timeline. */
function shapeCut(nodeId: string, shape: Partial<Pick<Timeline, 'ratio' | 'fit'>>) {
  const edit = useEdit.getState()
  if (edit.nodeId === nodeId) return edit.commit({ ...edit.tl, ...shape })
  const node = nodeById(nodeId)
  const tl = isEdit(node) ? node.data.timeline : undefined
  if (tl) useReel.getState().patch(nodeId, { timeline: { ...tl, ...shape } })
}

export function editRequest(node: ReelNode, p: AiEditParams) {
  const inputs = inputsBySlot(node, p.mode).filter((x) => x.nodes.length).map(({ slot, nodes }) => `${slot.key}: ${nodes.map((n) => `${n.id} "${n.data.name}"`).join(', ')}`)
  return fill(smartEdit, {
    node: node.id,
    name: node.data.name,
    inputs: inputs.join('; ') || 'none',
    steps: STEPS[p.mode] ?? fill(skillSteps),
    ratio: p.ratio === AUTO_RATIO ? 'of the source clips' : p.ratio,
    resolution: p.resolution,
    length: p.duration ? `Target length about ${p.duration} seconds.` : 'Choose the length that fits the material.',
  })
}

const CUT_TOOLS = ['edit_timeline', 'assemble_cut', 'add_transition', 'add_subtitles']

/** Whether an agent reply wrote to a cut; one that did not asked or answered in the chat instead. */
const wroteCut = (m: BotMessage | undefined) => !!m?.blocks.some((b) => b.type === 'tool_use' && CUT_TOOLS.includes(toolName(b.name)))

type ChatReply = { chat: BotChat; messages: (BotMessage & { parent_id?: string })[] }

async function settle(id: string) {
  const node = nodeById(id)
  const lock = isEdit(node) ? node.data.agentEditing : undefined
  if (!lock?.chat) return
  const res = await api(`/comfyreel/bot/chats/${lock.chat}`)
  if (!res.ok && res.status !== 404) return
  let reply: BotMessage | undefined
  if (res.ok) {
    const { chat, messages } = (await res.json()) as ChatReply
    reply = messages.find((m) => m.parent_id === lock.message)
    if (chat.busy && (!reply || reply.status === 'streaming')) return
  }
  const live = nodeById(id)
  if (isEdit(live) && live.data.agentEditing?.startedAt === lock.startedAt) {
    useReel.getState().patch(id, { agentEditing: undefined, agentAsked: reply && !wroteCut(reply) ? lock.chat : undefined })
  }
}

/** After the agent asked in the chat, a later turn there that writes the cut clears the question. */
async function recheck(id: string, chatId: string) {
  const res = await api(`/comfyreel/bot/chats/${chatId}`)
  if (!res.ok) return
  const { messages } = (await res.json()) as ChatReply
  const last = messages.filter((m) => m.role === 'assistant').pop()
  const live = nodeById(id)
  if (wroteCut(last) && isEdit(live) && live.data.agentAsked === chatId) useReel.getState().patch(id, { agentAsked: undefined })
}

export function useAgentDone(node: EditNode) {
  const chat = node.data.agentEditing?.chat
  const asked = node.data.agentAsked
  useEffect(() => {
    if (!chat) return
    void settle(node.id)
    return onComfyEvent('comfyreel-bot', (e: { event: string; chat_id?: string }) => {
      if (e.event === 'turn_done' && e.chat_id === chat) void settle(node.id)
    })
  }, [chat, node.id])
  useEffect(() => {
    if (!asked || chat) return
    return onComfyEvent('comfyreel-bot', (e: { event: string; chat_id?: string }) => {
      if (e.event === 'turn_done' && e.chat_id === asked) void recheck(node.id, asked)
    })
  }, [asked, chat, node.id])
}

/** The chat the agent is waiting in: an unanswered question card during the turn, or a reply that left the cut as it was. */
function useWaiting(node: EditNode, busy: boolean): string | null {
  const chat = node.data.agentEditing?.chat
  const asking = useBot((s) => !!chat && s.chatId === chat && s.messages.some((m) => m.blocks.some((b) => b.type === 'ask' && b.status === 'pending')))
  if (busy) return asking ? chat! : null
  return node.data.agentAsked ?? null
}

export function AiEdit({ node }: { node: EditNode }) {
  useReel((s) => s.edges)
  const patch = useReel((s) => s.patch)
  const [error, setError] = useState('')
  const params = paramsOf(node)
  const busy = agentBusy(node)
  const waiting = useWaiting(node, busy)
  const issue = slotIssue(node, params.mode)
  const set = (part: Partial<AiEditParams>) => {
    patch(node.id, { aiEdit: { ...params, ...part } })
    // the aspect and the fit shape the cut itself: its picture, preview and every export
    if (part.ratio !== undefined || part.fit !== undefined) shapeCut(node.id, { ...(part.ratio !== undefined ? { ratio: part.ratio } : {}), ...(part.fit !== undefined ? { fit: part.fit } : {}) })
  }
  const area = useRef<HTMLDivElement>(null)
  const text = node.data.prompt.trim()
  const ready = !busy && !issue && !!text
  const send = async () => {
    if (!ready) return
    const startedAt = Date.now()
    setError('')
    if (useEdit.getState().nodeId === node.id) useEdit.getState().close()
    patch(node.id, { settings: { ...node.data.settings, resolution: params.resolution }, agentEditing: { startedAt, chat: '' }, agentAsked: undefined })
    useBot.setState({ open: true })
    try {
      const message = await sendMessage(text, [], editRequest(node, params), modeOf(params.mode).skill)
      patch(node.id, { agentEditing: { startedAt, chat: message.chat_id, message: message.id } })
    } catch (e) {
      patch(node.id, { agentEditing: undefined })
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  const note = waiting ? t(busy ? 'aiEdit.waiting' : 'aiEdit.asked') : busy ? t('aiEdit.busy') : error || issue
  const toChat = () => { useBot.setState({ open: true }); void openChat(waiting) }
  return (
    <div className="cr-ai-edit">
      <PromptBox node={node} area={area} hint={t('aiEdit.placeholder')} disabled={busy} onSubmit={() => void send()} />
      {note && (
        <div className={`cr-ai-edit-note${error ? ' is-error' : waiting || (issue && !busy) ? ' is-warn' : ''}`}>
          {note}{waiting && <button className="cr-ai-edit-link" onClick={toChat}>{t('aiEdit.openChat')}</button>}
        </div>
      )}
      <div className="cr-ai-edit-bar">
        <AiModePicker value={params.mode} disabled={busy} onPick={(mode) => set({ mode })} />
        <AiParamsPicker node={node} params={params} disabled={busy} onChange={set} />
        <span className="cr-gen-fill" />
        <button className="cr-gen-go" title={ready ? t('aiEdit.send') : note || t('aiEdit.needPrompt')} disabled={!ready} onClick={() => void send()}><IconArrowUp /></button>
      </div>
    </div>
  )
}
