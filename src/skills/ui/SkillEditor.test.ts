import { describe, expect, it } from 'vitest'

import { MAX_BYTES, PRIMARY, type SkillForm } from '../skills'
import { validate } from './SkillEditor'

const form: SkillForm = { name: 'Kit', description: 'd', use_scenario: 'u', how_to_use: 'h', output: 'o', type: 'image' }

describe('validate', () => {
  it('accepts a long file', () => {
    expect(validate(form, [{ path: PRIMARY, content: 'a'.repeat(60000) }])).toEqual({})
  })

  it('rejects files over the total size', () => {
    const half = 'a'.repeat(MAX_BYTES / 2 + 1)
    expect(validate(form, [{ path: PRIMARY, content: half }, { path: 'refs/a.md', content: half }]).files).toBeTruthy()
  })
})
