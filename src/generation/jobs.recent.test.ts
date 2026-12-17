import { beforeEach, describe, expect, it, vi } from 'vitest'

import { canvas, media, node } from '../__tests__/graph'
import { kindNode, useReel } from '../canvas/store'
import { subjectLink, useLibrary, type Subject } from '../library/library'

const refuse = { on: false }

vi.mock('../platform/comfy/queue', () => ({
  queuePrompt: vi.fn<() => Promise<string>>(async () => {
    if (refuse.on) throw new Error('queue refused')
    return 'p1'
  }),
  interrupt: vi.fn<() => Promise<void>>(async () => {}),
  waitForFiles: vi.fn<() => Promise<string[]>>(() => new Promise(() => {})),
  targetHosts: () => ['local'],
}))

const { run } = await import('./jobs')
const { queuePrompt } = await import('../platform/comfy/queue')

const settle = () => new Promise((r) => setTimeout(r, 0))

const subject = (id: string, kind: Subject['kind']): Subject => ({ id, name: id, kind, description: '', image: media(`${id}.png`), created: 1 })

const cast = [subject('c1', 'character'), subject('c2', 'character'), subject('s1', 'scene')]

const ref = (s: Subject, y: number) => node('image', { outputs: [s.image], subject: subjectLink(s) }, y)

const subjectPosts = () => vi.mocked(fetch).mock.calls.filter(([url, init]) => typeof url === 'string' && url.endsWith('/comfyreel/subjects') && init?.method === 'POST')
  .map(([, init]) => JSON.parse(init!.body as string).items.map((s: Subject) => s.id))

function scene() {
  const refs = [ref(cast[0], 1), ref(cast[0], 2), ref(cast[1], 3), ref(cast[2], 4), ref(subject('builtin:mia', 'character'), 5)]
  return canvas(node('image', { prompt: 'two friends at the station' }), refs)
}

beforeEach(() => {
  refuse.on = false
  vi.mocked(fetch).mockClear()
  vi.mocked(queuePrompt).mockClear()
  useReel.setState({ nodes: [], edges: [] })
  useLibrary.setState({ subjects: cast })
})

describe('characters used by a generation', () => {
  it('marks each own character the references link to once the job is queued', async () => {
    const target = scene()
    await run(target.id)
    await settle()
    expect(kindNode(target.id, 'image')!.data.job).toMatchObject({ id: 'p1' })
    expect(useLibrary.getState().subjects.map((s) => [s.id, typeof s.used])).toEqual([['c1', 'number'], ['c2', 'number'], ['s1', 'undefined']])
    expect(subjectPosts()).toEqual([['c1', 'c2']])
  })

  it('marks nothing when the job could not be queued', async () => {
    refuse.on = true
    const target = scene()
    await run(target.id)
    await settle()
    expect(queuePrompt).toHaveBeenCalled()
    expect(kindNode(target.id, 'image')!.data.error).toBeTruthy()
    expect(useLibrary.getState().subjects.map((s) => s.used)).toEqual([undefined, undefined, undefined])
    expect(subjectPosts()).toEqual([])
  })
})
