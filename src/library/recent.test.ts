import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { serveReel, type Reel } from '../__tests__/reelApi'
import { useReel } from '../canvas/store'
import { addSubject, loadSubjects, updateSubject, useLibrary, type Subject } from './library'
import { markUsed, recentFirst } from './recent'
import { insertSubject } from './ui/LibraryPanels'

const subject = (id: string, kind: Subject['kind'], created: number, used?: number): Subject => ({ id, name: id, kind, description: '', image: `/${id}.png`, created, ...(used && { used }) })

const posted = (reel: Reel) => reel.requests.filter((r) => r.method === 'POST' && r.path === '/api/comfyreel/subjects').map((r) => r.body!.items.map((s: Subject) => s.id))

const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => useReel.setState({ nodes: [], edges: [] }))

afterEach(() => vi.mocked(fetch).mockReset())

describe('last use of a character', () => {
  it('keeps the time through load and save, and a new subject starts unused', async () => {
    const reel = serveReel({ items: { subjects: [subject('c1', 'character', 1, 50)] } })
    await loadSubjects()
    expect(useLibrary.getState().subjects[0].used).toBe(50)
    await updateSubject('c1', (s) => ({ ...s, description: 'red coat' }))
    expect(reel.items.subjects[0]).toMatchObject({ id: 'c1', used: 50, description: 'red coat' })
    const id = await addSubject({ ...subject('x', 'character', 0, 50) })
    expect(reel.items.subjects.find((s) => s.id === id)!.used).toBeUndefined()
  })

  it('marks a character inserted on the canvas', async () => {
    const reel = serveReel({ items: { subjects: [subject('c1', 'character', 1), subject('c2', 'character', 2)] } })
    await loadSubjects()
    const before = Date.now()
    insertSubject(useLibrary.getState().subjects[0], { x: 0, y: 0 })
    await settle()
    expect(useLibrary.getState().subjects.find((s) => s.id === 'c1')!.used).toBeGreaterThanOrEqual(before)
    expect(useLibrary.getState().subjects.find((s) => s.id === 'c2')!.used).toBeUndefined()
    expect(posted(reel)).toEqual([['c1']])
    expect(reel.items.subjects.find((s) => s.id === 'c1')!.used).toBeGreaterThanOrEqual(before)
  })

  it('leaves scenes, props and the built-in cast alone', async () => {
    const reel = serveReel({ items: { subjects: [subject('s1', 'scene', 1), subject('p1', 'prop', 2)] } })
    await loadSubjects()
    for (const s of useLibrary.getState().subjects) insertSubject(s, { x: 0, y: 0 })
    insertSubject(subject('builtin:mia', 'character', 0), { x: 0, y: 0 })
    await markUsed(['s1', 'p1', 'builtin:mia'])
    await settle()
    expect(useLibrary.getState().subjects.map((s) => s.used)).toEqual([undefined, undefined])
    expect(posted(reel)).toEqual([])
  })

  it('writes each distinct character once', async () => {
    const reel = serveReel({ items: { subjects: [subject('c1', 'character', 1), subject('c2', 'character', 2), subject('s1', 'scene', 3)] } })
    await markUsed(['c1', 'c2', 'c1', 's1'])
    expect(posted(reel)).toEqual([['c1', 'c2']])
  })
})

describe('recentFirst', () => {
  it('puts the latest use first and orders unused ones by creation, newest first', () => {
    const list = [subject('old', 'character', 1), subject('new', 'character', 9), subject('usedOld', 'character', 2, 5), subject('usedNew', 'character', 3, 20)]
    expect(recentFirst(list).map((s) => s.id)).toEqual(['usedNew', 'new', 'usedOld', 'old'])
    expect(list.map((s) => s.id)).toEqual(['old', 'new', 'usedOld', 'usedNew'])
  })
})
