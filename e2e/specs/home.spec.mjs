import { COMFY, T } from '../lib/env.mjs'
import { expect, test } from '../lib/fixtures.mjs'
import { comfy } from '../lib/reel.mjs'

async function seed(reel, name) {
  await reel.newProject(name)
  return reel.project
}

async function projectsNamed(part, trashed = false) {
  const { projects } = await comfy(`/comfyreel/projects${trashed ? '?trashed=1' : ''}`)
  return projects.filter((p) => p.name.includes(part))
}

async function dropNamed(part) {
  for (const p of [...await projectsNamed(part), ...await projectsNamed(part, true)]) await comfy(`/comfyreel/projects/${p.id}`, { method: 'DELETE' })
}

const projectOfUrl = (page) => new URL(page.url()).searchParams.get('project')

const stored = (id) => comfy(`/comfyreel/projects/${id}`).then((p) => p?.nodes ?? [], () => [])

test('home tiles open new canvases with the picked start node', async ({ reel, page }) => {
  await page.goto(`${COMFY}/comfyreel/`)
  await page.getByRole('button', { name: 'Z-Image Turbo', exact: true }).click()
  await expect(page.locator('.react-flow__pane')).toBeVisible()
  const first = projectOfUrl(page)
  reel.projects.push(first)
  await expect.poll(async () => (await stored(first)).map((n) => n.data.model)).toContain('z-image-turbo')
  await reel.open(first)
  await expect.poll(async () => (await reel.canvas()).nodes.map((n) => n.model)).toContain('z-image-turbo')
  await page.goto(`${COMFY}/comfyreel/`)
  await page.locator('.cr-home-quick button', { hasText: T('quick.audio') }).click()
  await expect(page.locator('.react-flow__pane')).toBeVisible()
  const second = projectOfUrl(page)
  reel.projects.push(second)
  await expect.poll(async () => (await stored(second)).map((n) => n.type)).toContain('audio')
  await reel.open(second)
  await expect.poll(async () => (await reel.canvas()).nodes.map((n) => n.type)).toContain('audio')
  await page.goto(`${COMFY}/comfyreel/`)
  await page.locator('.cr-home-features button', { hasText: T('home.feature.script') }).click()
  await expect(page.locator('.react-flow__pane')).toBeVisible()
  reel.projects.push(projectOfUrl(page))
})

test('projects view: search, rename, duplicate, cover, trash and restore', async ({ reel, page, context }) => {
  const name = `h-${reel.tag}`
  await seed(reel, name)
  const cardMenu = async (label, item) => {
    await page.goto(`${COMFY}/comfyreel/?view=projects`)
    await page.locator('.cr-proj-search input').fill(reel.tag)
    const card = page.locator('.cr-proj-card', { hasText: label }).first()
    await card.hover()
    await card.locator('.cr-home-more').click({ force: true })
    await page.locator('.cr-zoom-menu button', { hasText: item }).click()
  }
  await cardMenu(name, T('home.rename'))
  await page.locator('.cr-home-rename').fill(`r-${reel.tag}`)
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await projectsNamed(`r-${reel.tag}`)).length).toBe(1)
  await cardMenu(`r-${reel.tag}`, T('home.changeCover'))
  await page.locator('.cr-cover-tile', { hasText: T('shell.coverAuto') }).click()
  await cardMenu(`r-${reel.tag}`, T('home.duplicate'))
  await page.getByRole('button', { name: T('home2.later'), exact: true }).click()
  await expect.poll(async () => (await projectsNamed(reel.tag)).length).toBe(2)
  await cardMenu(`r-${reel.tag}`, T('home.delete'))
  await page.getByRole('button', { name: T('home.delete'), exact: true }).last().click()
  await expect.poll(async () => (await projectsNamed(reel.tag, true)).length).toBe(1)
  await page.locator('.cr-proj-btn', { hasText: T('home.nav.trash') }).click()
  await page.locator('.cr-trash-row', { hasText: reel.tag }).locator('input').check()
  await page.locator('.cr-trash-foot .is-primary').click()
  await expect.poll(async () => (await projectsNamed(reel.tag, true)).length).toBe(0)
  await page.locator('.cr-trash .cr-chars-icon').click()
  const opened = context.waitForEvent('page')
  await page.locator('.cr-proj-card', { hasText: `r-${reel.tag}` }).first().click()
  const tab = await opened
  await expect(tab.locator('.react-flow__pane')).toBeVisible()
  await tab.close()
  await dropNamed(reel.tag)
})

test('home navigation: recent list, view all, library views, back to ComfyUI', async ({ reel, page }) => {
  await seed(reel, `n-${reel.tag}`)
  await page.goto(`${COMFY}/comfyreel/`)
  await expect(page.locator('.cr-home-list .cr-home-card').first()).toBeVisible()
  await page.locator('.cr-home-all').click()
  await expect(page.locator('.cr-proj-head')).toBeVisible()
  await page.locator('.cr-proj-back').click()
  await page.locator('.cr-home-nav', { hasText: T('home.nav.library') }).click()
  await expect(page.locator('.cr-subjlib-tabs')).toBeVisible()
  for (const k of ['character', 'scene', 'prop', 'effect', 'other', 'none', 'all']) await page.locator('.cr-subjlib-tabs button', { hasText: T(`library.kind.${k}`) }).click()
  await page.locator('.cr-home-nav', { hasText: T('home.nav.home') }).click()
  await page.locator('.cr-home-back').click()
  await expect(page).not.toHaveURL(/comfyreel/)
})
