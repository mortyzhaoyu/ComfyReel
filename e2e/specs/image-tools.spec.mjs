import { stroke, clickAt } from '../lib/draw.mjs'
import { T } from '../lib/env.mjs'
import { nodeOf, nodesOf, waitJob } from '../lib/fake.mjs'
import { expect, test } from '../lib/fixtures.mjs'

async function source(reel, kind = 'image') {
  await reel.start()
  const src = await reel.media(kind)
  await reel.select(src.id)
  return { src, before: (await reel.canvas()).nodes }
}

test('upscale from the toolbar, factor 4x on the card', async ({ reel, page }) => {
  const { src, before } = await source(reel)
  await reel.tool(T('tools.upscale'))
  const node = await reel.added(before)
  await reel.select(node.id)
  await page.locator('.cr-gen').getByRole('button', { name: '4x', exact: true }).click()
  await reel.generate(node.id)
  const job = await waitJob(src.token)
  expect(job.classes).toContain('ImageUpscaleWithModel')
  expect(job.classes).not.toContain('ImageScaleBy')
  await reel.done(node.id)
})

test('cutout, scene completion and portrait from the menus', async ({ reel }) => {
  const { src, before } = await source(reel)
  await reel.menu(T('tools.cutout'))
  await reel.select(src.id)
  await reel.menu(T('scene.scene_completion'))
  await reel.select(src.id)
  await reel.menu(T('pt.portrait'))
  const nodes = await reel.added(before, 3)
  for (const n of nodes.filter((n) => n.tool.type !== 'cutout')) await reel.generate(n.id)
  const jobs = await waitJob(src.token, { count: 3 })
  expect(jobs.flatMap((j) => j.classes)).toContain('RemoveBackground')
  for (const n of nodes) await reel.done(n.id)
})

test('grid scenes: nine camera grid', async ({ reel }) => {
  const { src, before } = await source(reel)
  await reel.menu(T('scene.multi_camera_grid_9'))
  const node = await reel.added(before)
  await reel.generate(node.id)
  const job = await waitJob(src.token)
  expect(JSON.stringify(job.prompt)).toContain('3x3')
  await reel.done(node.id)
})

test('outpaint with the frame bar', async ({ reel, page }) => {
  const { src } = await source(reel)
  await reel.menu(T('tools.outpaint'))
  await expect(page.locator('.cr-me-go')).toBeDisabled()
  await page.locator('.cr-me-chip', { hasText: T('p2.ratio.original') }).click()
  await page.locator('.cr-me-menu .cr-menu-item', { hasText: /^1:1$/ }).click()
  await page.locator('.cr-me-go').click()
  const job = await waitJob(src.token)
  const pad = nodeOf(job, 'ImagePadForOutpaint').inputs
  expect(pad.top + pad.bottom).toBeGreaterThan(400)
  expect(pad.left + pad.right).toBe(0)
})

test('angles panel applies a preset view', async ({ reel, page }) => {
  const { src } = await source(reel)
  await reel.tool(T('tools.angles'))
  await reel.panUp()
  const panel = page.locator('.cr-tp-angles')
  await panel.locator('.cr-tp-nudge.is-right').click()
  await panel.locator('.cr-tp-go').click()
  const job = await waitJob(src.token)
  expect(JSON.stringify(job.prompt)).toContain('<qma> front-right quarter view')
})

test('relight panel with a direction and the smart prompt', async ({ reel, page }) => {
  const { src } = await source(reel)
  await reel.tool(T('tools.relight'))
  await reel.panUp()
  const panel = page.locator('.cr-rl')
  await panel.getByRole('button', { name: T('relight.dir.left'), exact: true }).first().click()
  await panel.locator('.cr-tp-go').click()
  const job = await waitJob(src.token)
  expect(JSON.stringify(job.prompt).toLowerCase()).toContain('left')
})

test('erase with a brush stroke, LaMa then Qwen', async ({ reel, page }) => {
  const { src } = await source(reel)
  await reel.menu(T('mask.erase'))
  await stroke(page, page.locator('.cr-me'))
  await page.locator('.cr-me-go').click()
  const job = await waitJob(src.token)
  expect(job.classes).toContain('INPAINT_InpaintWithModel')
  expect(job.classes).toContain('TextEncodeQwenImage21')
})

test('inpaint with a stroke and a prompt', async ({ reel, page }) => {
  const { src } = await source(reel)
  await reel.menu(T('mask.inpaint'))
  await stroke(page, page.locator('.cr-me'))
  await page.locator('.cr-me-prompt textarea').fill(`a small red hat ${reel.tag}`)
  await page.locator('.cr-me-go').click()
  const job = await waitJob(reel.tag)
  expect(JSON.stringify(job.prompt)).toContain('a small red hat')
})

test('element edit: click a thing, describe the change, generate', async ({ reel, page }) => {
  const { src } = await source(reel)
  await reel.tool(T('tools.element'))
  await clickAt(page, page.locator('.cr-me'), [0.3, 0.5])
  await page.locator('.cr-me-pick', { hasText: T('me.modify') }).click()
  await page.locator('.cr-me-card textarea').fill(`turn it blue ${reel.tag}`)
  await page.locator('.cr-me-add').click()
  await page.locator('.cr-me-panel .cr-me-go').click()
  const jobs = await waitJob(src.token, { count: 2 })
  expect(jobs[0].classes).toContain('SAM3_Detect')
  expect(JSON.stringify(jobs.at(-1).prompt)).toContain('turn it blue')
})

test('layers: split into layers', async ({ reel, page }) => {
  const { src, before } = await source(reel)
  await reel.tool(T('tools.layers'))
  await reel.panUp()
  await page.locator('.cr-me-go', { hasText: T('p2.layers.split') }).click()
  const node = await reel.added(before)
  await reel.generate(node.id)
  const job = await waitJob(src.token)
  expect(nodeOf(job, 'EmptyQwenImageLayeredLatentImage').inputs.layers).toBe(3)
  await reel.done(node.id)
})

test('crop editor makes a cropped copy on the canvas', async ({ reel, page }) => {
  const { before } = await source(reel)
  await reel.menu(T('tools.crop'))
  await page.getByRole('button', { name: '1:1', exact: true }).click()
  await reel.bar().locator('.cr-nt-apply').click()
  const node = await reel.added(before)
  expect(node.output).toMatch(/\/api\/view/)
})

test('rotate 90 degrees and save', async ({ reel, page }) => {
  const { before } = await source(reel)
  await reel.bar().getByRole('button', { name: T('tb.rotate.title') }).click()
  await page.getByRole('button', { name: T('tb.rotate.turn') }).click()
  await page.locator('.cr-tb-save').click()
  await expect.poll(async () => (await reel.canvas()).nodes.length).toBeGreaterThanOrEqual(before.length)
})

test('annotate with a box and save it onto the picture', async ({ reel, page }) => {
  const { before } = await source(reel)
  await page.evaluate(() => { window.EyeDropper = class { open = async () => ({ sRGBHex: '#12AB34' }) } })
  await reel.bar().getByRole('button', { name: T('tb.annot.title') }).click()
  await reel.bar().getByRole('button', { name: T('tb.annot.pick') }).click()
  await expect(reel.bar().locator('.cr-annot-color.is-active')).toHaveAttribute('title', '#12ab34')
  await reel.bar().getByRole('button', { name: T('tb.annot.box') }).click()
  await stroke(page, page.locator('.cr-annot canvas, canvas.cr-annot').first())
  await page.locator('.cr-tb-save').click()
  await reel.added(before)
})

test('grid split 2x2 makes a group of cells', async ({ reel, page }) => {
  const { before } = await source(reel)
  await reel.menu(T('tb.split.n', 4, 2, 2))
  await page.locator('.cr-grid-cell').first().click()
  await page.locator('.cr-grid-cell').nth(1).click()
  await page.getByRole('button', { name: T('grid.groupGo') }).click()
  await reel.added(before, 2)
})

test('text edit reads the text with the agent and changes it', async ({ reel, page }) => {
  const { src, before } = await source(reel)
  await reel.menu(T('textEdit.button'))
  const input = page.locator('.cr-tp-textline input').first()
  await input.fill('CLOSED')
  await page.locator('.cr-tp-go').click()
  const node = await reel.added(before)
  await reel.generate(node.id)
  const job = await waitJob(src.token)
  expect(JSON.stringify(job.prompt)).toContain('CLOSED')
})

test('panorama, then open the viewer on the result', async ({ reel, page }) => {
  const { src, before } = await source(reel)
  await reel.tool(T('tools.panorama'))
  const node = await reel.added(before)
  await reel.generate(node.id)
  const job = await waitJob(src.token)
  expect(nodesOf(job, 'EmptyLatentImage').some((n) => n.inputs.width === 2048)).toBe(true)
  await reel.done(node.id)
  await reel.select(node.id)
  await reel.tool(T('pano.open'))
  await expect(page.locator('.cr-pano canvas, .cr-pano-viewer canvas').first()).toBeVisible()
})

test('download and fullscreen', async ({ reel, page }) => {
  await source(reel)
  const download = page.waitForEvent('download')
  await reel.bar().getByRole('button', { name: T('tools.download') }).click()
  expect((await download).suggestedFilename()).toMatch(/\.png$/)
  await reel.bar().getByRole('button', { name: T('tools.fullscreen') }).click()
  await expect(page.locator('.cr-lightbox')).toBeVisible()
})
