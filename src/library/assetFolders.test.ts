import { afterEach, describe, expect, it, vi } from 'vitest'

import { serveReel } from '../__tests__/reelApi'
import { addFolder, addSubjectIn, countIn, loadFolders, moveFolder, removeFolder, renameFolder, useFolders } from './assetFolders'
import { useLibrary, type Subject } from './library'

afterEach(() => vi.mocked(fetch).mockReset())

const subject = (id: string, folder?: string): Subject => ({ id, name: id, kind: 'character', description: '', image: '', created: 0, folder })

describe('countIn', () => {
  it('counts the subjects in a folder and in every folder below it', () => {
    useFolders.setState({ folders: [{ id: 'heroes', name: 'Heroes', parent: 'character' }, { id: 'foxes', name: 'Foxes', parent: 'heroes' }, { id: 'loose', name: 'Loose' }] })
    const subjects = [subject('a'), subject('b'), subject('c', 'heroes'), subject('d', 'foxes'), subject('e', 'foxes'), subject('f', 'loose'), subject('g', 'gone')]
    expect(countIn('character', subjects)).toBe(6)
    expect(countIn('heroes', subjects)).toBe(3)
    expect(countIn('foxes', subjects)).toBe(2)
    expect(countIn('loose', subjects)).toBe(1)
    expect(countIn('scene', subjects)).toBe(0)
  })
})

describe('folders', () => {
  it('reads a folder under a built-in kind or under another folder as one parent', async () => {
    serveReel({ folders: [{ id: 'heroes', name: 'Heroes', root: 'character', parent: null }, { id: 'foxes', name: 'Foxes', root: null, parent: 'heroes' }, { id: 'loose', name: 'Loose', root: null, parent: null }] })
    await loadFolders()
    expect(useFolders.getState().folders).toEqual([{ id: 'heroes', name: 'Heroes', parent: 'character' }, { id: 'foxes', name: 'Foxes', parent: 'heroes' }, { id: 'loose', name: 'Loose', parent: undefined }])
  })

  it('adds, renames and moves folders on the server', async () => {
    const reel = serveReel()
    await loadFolders()
    const heroes = await addFolder('Heroes', 'character')
    const foxes = await addFolder('Foxes', heroes)
    const loose = await addFolder('Loose')
    expect(reel.folders).toEqual([{ id: heroes, name: 'Heroes', root: 'character', parent: null }, { id: foxes, name: 'Foxes', root: null, parent: heroes }, { id: loose, name: 'Loose', root: null, parent: null }])
    await renameFolder(foxes, 'Fennecs')
    await moveFolder(foxes, 'scene')
    await moveFolder(loose, heroes)
    expect(reel.folders.slice(1)).toEqual([{ id: foxes, name: 'Fennecs', root: 'scene', parent: null }, { id: loose, name: 'Loose', root: null, parent: heroes }])
    expect(useFolders.getState().folders).toEqual([{ id: heroes, name: 'Heroes', parent: 'character' }, { id: foxes, name: 'Fennecs', parent: 'scene' }, { id: loose, name: 'Loose', parent: heroes }])
  })

  it('shows where the server put the subjects of a deleted folder', async () => {
    serveReel({
      folders: [{ id: 'heroes', name: 'Heroes', root: 'scene', parent: null }, { id: 'foxes', name: 'Foxes', root: null, parent: 'heroes' }],
      items: { subjects: [subject('a', 'heroes'), subject('b', 'foxes')] },
    })
    await loadFolders()
    await removeFolder('heroes')
    expect(useFolders.getState().folders).toEqual([{ id: 'foxes', name: 'Foxes', parent: 'scene' }])
    expect(useLibrary.getState().subjects.map((s) => [s.id, s.kind, s.folder])).toEqual([['a', 'scene', undefined], ['b', 'character', 'foxes']])
  })
})

describe('addSubjectIn', () => {
  it('saves a new subject under a built-in kind or inside a folder', async () => {
    const reel = serveReel({ items: { subjects: [] } })
    const part = { name: 'Fox', kind: 'character' as const, description: '', image: '/fox.png' }
    await addSubjectIn(part, 'scene')
    await addSubjectIn({ ...part, folder: 'old' }, 'prop')
    await addSubjectIn(part, 'pretty')
    expect(reel.items.subjects.map((s) => [s.kind, s.folder])).toEqual([['character', 'pretty'], ['prop', undefined], ['scene', undefined]])
  })
})
