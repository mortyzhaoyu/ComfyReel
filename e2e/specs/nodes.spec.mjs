import { join } from 'node:path'

import { OUT, T } from '../lib/env.mjs'
import { expect, test } from '../lib/fixtures.mjs'

const action = (reel, id, key) => reel.node(id).locator('.cr-empty-action', { hasText: T(key) })

test('empty text node actions: write, text to video, text to music, describe an image', async ({ reel, page }) => {
  await reel.start()
  const a = await reel.add('text', {})
  await action(reel, a, 'text.write').click()
  const editor = reel.node(a).locator('[contenteditable=true]').first()
  await editor.click()
  await page.keyboard.type(`notes ${reel.tag}`)
  await page.locator('.react-flow__pane').click({ position: { x: 20, y: 500 } })
  await expect.poll(async () => (await reel.info(a)).text ?? '').toContain(reel.tag)
  const b = await reel.add('text', {})
  let before = (await reel.canvas()).nodes
  await action(reel, b, 'text.toVideo').click()
  const made = await reel.added(before, 2)
  expect(made.map((n) => n.type)).toEqual(expect.arrayContaining(['video', 'group']))
  const c = await reel.add('text', {})
  before = (await reel.canvas()).nodes
  await action(reel, c, 'text.toMusic').click()
  expect((await reel.added(before, 2)).some((n) => n.type === 'audio' && n.model === 'ace-step')).toBe(true)
  const d = await reel.add('text', {})
  const chooser = page.waitForEvent('filechooser')
  await action(reel, d, 'text.describe').click()
  await (await chooser).setFiles(join(OUT, 'inputs', 'image.png'))
  await expect.poll(async () => (await reel.info(d)).prompt ?? '').toBe(T('text.describePrompt'))
  await reel.generate(d)
  const done = await reel.done(d)
  expect(done.text).toContain('假 LLM')
})

test('empty media node quick actions', async ({ reel, page }) => {
  await reel.start()
  const pick = async (id, key, files) => {
    const chooser = page.waitForEvent('filechooser')
    await action(reel, id, key).click()
    await (await chooser).setFiles(files.map((f) => join(OUT, 'inputs', f)))
  }
  const image = await reel.add('image', { x: 0, y: 0 })
  let before = (await reel.canvas()).nodes
  await pick(image, 'try.imageToImage', ['image.png'])
  await reel.added(before)
  const up = await reel.add('image', { x: 0, y: 900 })
  before = (await reel.canvas()).nodes
  await pick(up, 'try.upscaleImage', ['image.png'])
  await reel.added(before)
  const video = await reel.add('video', { x: 0, y: 1800 })
  before = (await reel.canvas()).nodes
  await pick(video, 'try.firstLastFrame', ['image.png', 'portrait.png'])
  await reel.added(before, 2)
  const long = await reel.add('video', { x: 0, y: 2700 })
  await action(reel, long, 'long.preset').click()
  await expect.poll(async () => (await reel.info(long)).settings.mode).toBe('long')
  const audio = await reel.add('audio', { x: 0, y: 3600 })
  before = (await reel.canvas()).nodes
  await pick(audio, 'try.audioToVideo', ['speech.flac'])
  expect((await reel.added(before)).id).toBeTruthy()
})

test('media node pager and video player controls', async ({ reel, page }) => {
  await reel.start()
  const id = await reel.add('image', { prompt: `pager ${reel.tag}`, settings: { count: 2 }, model: 'z-image-turbo' })
  await reel.generate(id)
  await reel.done(id)
  const node = reel.node(id)
  await node.hover()
  await node.locator('button').filter({ has: page.locator('svg') }).last().click()
  const video = await reel.media('video')
  await reel.select(video.id)
  const player = reel.node(video.id)
  await player.locator('button').first().click()
  await player.locator('button').first().click()
  await expect(player.locator('video')).toHaveCount(1)
})

test('a video plays while the pointer rests on it unless play on hover is off in settings', async ({ reel, page }) => {
  await reel.start()
  const { id } = await reel.media('video')
  await reel.mcp('focus', { ids: [id] })
  const hold = reel.node(id).locator('.cr-vhold')
  const playing = () => reel.node(id).locator('video').evaluate((v) => !v.paused).catch(() => false)
  const flip = async (on) => {
    await page.locator('.cr-topbar .cr-logo').first().click()
    await page.locator('.cr-zoom-menu button', { hasText: T('settings.title') }).first().click()
    const box = page.locator('.cr-settings .cr-pref', { hasText: T('controls.hoverPlay') }).locator('input')
    await expect(box).toBeChecked({ checked: !on })
    await box.evaluate((el) => el.click())
    await expect(box).toBeChecked({ checked: on })
    await page.keyboard.press('Escape')
    await expect(page.locator('.cr-settings')).toBeHidden()
  }
  await expect(page.locator('.cr-ctl')).toHaveCount(4)
  await hold.hover()
  await expect.poll(playing).toBe(true)
  await page.mouse.move(5, 300)
  await expect.poll(playing).toBe(false)
  await flip(false)
  await hold.hover()
  await page.waitForTimeout(900)
  expect(await playing()).toBe(false)
  await page.mouse.move(5, 300)
  await flip(true)
  await hold.hover()
  await expect.poll(playing).toBe(true)
  await page.mouse.move(5, 300)
})

test('links of a selected node show the moving light unless it is off in settings', async ({ reel, page }) => {
  await reel.start()
  const { id } = await reel.mcp('add_node', { kind: 'text', text: 'a' })
  await reel.mcp('add_node', { kind: 'image', inputs: [id] })
  const flip = async (on) => {
    await page.locator('.cr-topbar .cr-logo').first().click()
    await page.locator('.cr-zoom-menu button', { hasText: T('settings.title') }).first().click()
    const box = page.locator('.cr-settings .cr-pref', { hasText: T('controls.edgeFlow') }).locator('input')
    await box.evaluate((el) => el.click())
    await expect(box).toBeChecked({ checked: on })
    await page.keyboard.press('Escape')
    await expect(page.locator('.cr-settings')).toBeHidden()
  }
  await reel.select(id)
  await expect(page.locator('.cr-edge-flow')).toHaveCount(1)
  await flip(false)
  await reel.select(id)
  await expect(page.locator('.react-flow__edge-path.is-lit')).toHaveCount(1)
  await expect(page.locator('.cr-edge-flow')).toHaveCount(0)
  await flip(true)
  await reel.select(id)
  await expect(page.locator('.cr-edge-flow')).toHaveCount(1)
})
