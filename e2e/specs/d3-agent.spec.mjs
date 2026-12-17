import { T } from '../lib/env.mjs'
import { composition, director, expect, field, openEditor, openNav, saved, setBox, summary, test, treeRow } from '../lib/d3.mjs'

const STAGE = (image) => [
  { op: 'add_character', ref: 'alice', body: 'female', at: { x: -0.5, z: 0.4 }, facing: 'right', pose: 'think', color: '#ff0000' },
  { op: 'add_character', ref: '小明', body: 'wolf', at: { x: 0.5, z: 0.4 }, facing: 'left', scale: 1.2 },
  { op: 'add_prop', ref: 'box', asset: 'cube', at: { x: 0, z: 0.8 }, rotation_deg: 45, color: '#00ff00' },
  { op: 'add_prop', ref: 'poster', asset: 'image_board', at: { x: 0, z: 1 }, image_ref: image },
  { op: 'add_empty_object', ref: 'mark', at: { x: 0, z: 0.2 } },
  { op: 'add_group', ref: 'pair', members: ['alice', '小明'] },
  { op: 'add_camera', ref: 'close', shot_size: 'close', angle: 'bird_eye', side: 'left', look_at: 'alice', fov: 35 },
  { op: 'set_environment', sky_color: '#334455', panorama_ref: image },
  { op: 'set_duration', seconds: 3 },
  { op: 'animate_character', ref: 'alice', keyframes: [{ at_sec: 0, at: { x: -0.5, z: 0.4 } }, { at_sec: 2, at: { x: 0.5, z: 0.6 }, pose: 'wave' }], walk_cycle: true },
  { op: 'animate_character', ref: '小明', keyframes: [{ at_sec: 0, facing: 'camera' }], path: 'ring' },
  { op: 'animate_camera', ref: 'close', keyframes: [{ at_sec: 0, shot_size: 'long' }, { at_sec: 2, shot_size: 'medium', fov: 30 }] },
  { op: 'animate_camera', ref: 'director-main-camera', moves: [{ from_sec: 0, to_sec: 3, preset: 'orbit', follow: 'alice' }] },
  { op: 'read' },
]

test('director_apply builds a new director node from commands', async ({ reel }) => {
  await reel.start()
  const image = await reel.media('image')
  const res = await reel.mcp('director_apply', { commands: STAGE(image.id) })
  expect(res.error, JSON.stringify(res)).toBeUndefined()
  expect(res.target_node).toMatch(/^d-/)
  expect(Object.keys(res.ref_ids)).toEqual(expect.arrayContaining(['alice', '小明', 'box', 'poster', 'mark', 'pair', 'close']))
  const s = res.scene_summary
  expect(s.characters.map((c) => [c.body, c.pose])).toEqual([['female', 'think'], ['wolf', 'stand']])
  expect(s.props.map((p) => [p.asset, p.has_image])).toEqual([['cube', false], ['image_board', true]])
  expect(s.props[0].rotation_deg).toBe(45)
  expect(s.groups[0].members).toEqual([res.ref_ids.alice, res.ref_ids['小明']])
  expect(s.cameras.find((c) => c.id === res.ref_ids.close)).toMatchObject({ look_at: res.ref_ids.alice, fov: 35 })
  expect(s.environment).toMatchObject({ has_panorama: true, sky_color: '#334455' })
  expect(s.timeline).toMatchObject({ duration_sec: 3, character_track_count: 2, camera_track_count: 1 })
  const c = await composition(reel, res.target_node)
  expect(c.animation.characterTracks.find((tr) => tr.targetId === res.ref_ids.alice).autoWalk).toBe(true)
  const wolf = c.animation.characterTracks.find((tr) => tr.targetId === res.ref_ids['小明'])
  expect(wolf.interpolation).toBe('catmullRom')
  expect(wolf.transformKeyframes.length).toBeGreaterThan(2)
  const node = (await reel.canvas()).nodes.find((n) => n.id === res.target_node)
  expect(node.type).toBe('director3d')
})

test('director_apply revisions, validation errors and edits on an existing scene', async ({ reel }) => {
  await reel.start()
  const first = await reel.mcp('director_apply', { commands: [{ op: 'add_character', ref: 'a', at: { x: 0, z: 0.5 } }] })
  const target = first.target_node
  const again = await reel.mcp('director_apply', { target_node: target, commands: [{ op: 'add_prop', ref: 'b', asset: 'rock', at: { x: 0, z: 0.5 } }] })
  expect(again.error).toBe('revision_required')
  expect(again.current_revision).toBe(first.revision)
  expect((await reel.mcp('director_apply', { target_node: target, base_revision: 'r_bad', commands: [{ op: 'read' }, { op: 'set_duration', seconds: 2 }] })).error).toBe('revision_conflict')
  const bad = await reel.mcp('director_apply', { target_node: target, base_revision: first.revision, commands: [{ op: 'read' }, { op: 'add_prop', ref: 'b', asset: 'rocket', at: { x: 0, z: 0 } }] })
  expect(bad).toMatchObject({ error: 'invalid_command', failed_command_index: 1 })
  expect((await reel.mcp('director_apply', { target_node: target, commands: [{ op: 'capture' }, { op: 'read' }] })).error).toBe('output_order')
  expect((await reel.mcp('director_apply', { target_node: target, commands: [] })).error).toBe('invalid_command_count')
  // unknown arguments are refused by the tool's own argument check, before the director sees them
  await expect(reel.mcp('director_apply', { target_node: target, extra: 1, commands: [{ op: 'read' }] })).rejects.toThrow(/unknown field extra/)
  const missing = await reel.mcp('director_apply', { target_node: target, base_revision: first.revision, commands: [{ op: 'set_environment', panorama_ref: 'i-nothere' }] })
  expect(missing.error).toBe('external_ref_not_found')
  await expect(reel.mcp('director_apply', { target_node: 'i-nothere', commands: [{ op: 'read' }] })).rejects.toThrow(/no director node/)
  const charId = first.ref_ids.a
  const edit = await reel.mcp('director_apply', {
    target_node: target,
    base_revision: first.revision,
    commands: [
      { op: 'update', ref: charId, body: 'chibi', pose: 'sit', at: { x: 1, z: 0 } },
      { op: 'add_prop', ref: 'b', asset: 'tree', at: { x: -1, z: 1 }, scale: 2 },
      { op: 'update', ref: 'b', rotation_deg: 90 },
      { op: 'remove', ref: 'b' },
      { op: 'read' },
    ],
  })
  expect(edit.error, JSON.stringify(edit)).toBeUndefined()
  expect(edit.scene_summary.characters[0]).toMatchObject({ body: 'chibi', pose: 'sit', at: { x: 1, z: 0 } })
  expect(edit.scene_summary.props).toEqual([])
  const removeMain = await reel.mcp('director_apply', { target_node: target, base_revision: edit.revision, commands: [{ op: 'remove', ref: 'director-main-camera' }] })
  expect(removeMain.error).toBeTruthy()
})

test('director_apply capture and record put images and a video on the canvas', async ({ reel, page }) => {
  await reel.start()
  const res = await reel.mcp('director_apply', {
    commands: [
      { op: 'add_character', ref: 'hero', body: 'muscular', at: { x: 0, z: 0.5 }, pose: 'fight' },
      { op: 'set_duration', seconds: 1 },
      { op: 'capture', views: '4', aspect_ratio: '1:1' },
      { op: 'record', aspect_ratio: '9:16', resolution: '720p' },
    ],
  })
  expect(res.error, JSON.stringify(res)).toBeUndefined()
  const [capture, record] = res.outputs
  expect(capture.nodes.map((n) => n.view)).toEqual(['front', 'right', 'back', 'left'])
  expect(record.node_type).toBe('video')
  expect(record.nodes[0]).toMatchObject({ duration_sec: 1 })
  expect(record.nodes[0].url).toMatch(/\.mp4/)
  expect(record.nodes[0].review_frames).toHaveLength(3)
  const nodes = (await reel.canvas()).nodes
  for (const n of capture.nodes) expect(nodes.find((x) => x.id === n.node_key).type).toBe('image')
  expect(nodes.find((x) => x.id === record.nodes[0].node_key).type).toBe('video')
  const shots = (await composition(reel, res.target_node)).cameras[0].screenshots
  expect(shots).toHaveLength(4)
})

test('director_apply works on the open editor and capture uses its engine', async ({ reel, page }) => {
  const { id } = await director(reel)
  const { revision } = await reel.mcp('director_apply', { target_node: id, commands: [{ op: 'read' }] })
  const res = await reel.mcp('director_apply', { target_node: id, base_revision: revision, commands: [{ op: 'add_character', ref: 'x', at: { x: 0, z: 0.3 } }, { op: 'capture', ref: 'director-main-camera' }] })
  expect(res.outputs[0].nodes).toHaveLength(1)
  await openNav(page, 'scene')
  const added = (await summary(reel, id)).characters.find((c) => c.id === res.ref_ids.x)
  await expect(page.locator('.d3-tree-row', { hasText: added.label })).toBeVisible()
  expect((await summary(reel, id)).cameras[0].id).toBe('director-main-camera')
})

test('animate_camera from the director chat replaces the camera path with its keys', async ({ reel, page }) => {
  const { id } = await director(reel)
  await page.locator(`.d3-toolbar .d3-tool[title="${T('d3t.timeline')}"]`).click()
  const row = page.locator('.d3t-group').filter({ has: page.locator('.d3t-name', { hasText: new RegExp(`^${T('d3t.mainCamera')}$`) }) })
  await row.locator('.d3t-draw').click()
  await page.locator('.d3t-menu.is-up button', { hasText: T('d3t.draw.ring') }).dispatchEvent('click')
  await expect(row.locator('.d3t-draw')).toHaveClass(/is-bound/)
  await saved(reel, id, (c) => [!!c.animation.cameraTracks[0].motionPathId, c.animation.motionPaths.length], [true, 1])
  await openNav(page, 'scene')
  await treeRow(page, T('d3.cameraLabel', 1)).click()
  await page.locator('.d3-tabs button', { hasText: T('d3.tabAttrs') }).click()
  await setBox(page.locator('.d3t-time .d3-num input').first(), 2)
  const shown = () => field(page, T('d3.position')).locator('.d3-num input').evaluateAll((els) => els.map((el) => Number(el.value)))
  const onPath = await shown()
  await page.locator('.d3t-composer input').fill(`D3CAMKEYS 从远景推到近景 ${reel.tag}`)
  await page.locator('.d3t-composer input').press('Enter')
  await saved(reel, id, (c) => [c.animation.cameraTracks[0].motionPathId ?? null, c.animation.motionPaths.length, c.animation.cameraTracks[0].keyframes.map((k) => k.time)], [null, 0, [0, 4]])
  const [a, b] = (await composition(reel, id)).animation.cameraTracks[0].keyframes.map((k) => k.position)
  const mid = ['x', 'y', 'z'].map((k) => (a[k] + b[k]) / 2)
  await expect.poll(async () => Math.max(...(await shown()).map((v, i) => Math.abs(v - mid[i])))).toBeLessThan(0.02)
  expect(await shown()).not.toEqual(onPath)
  await expect(row.locator('.d3t-key').first()).toBeVisible()
})

test('director_code reads and writes the Code panel script, trusted or not', async ({ reel, page }) => {
  await reel.start()
  const { target_node: id } = await reel.mcp('director_apply', { commands: [{ op: 'add_character', ref: 'a', at: { x: 0, z: 0.5 } }] })
  expect(await reel.mcp('director_code', { target_node: id })).toEqual({ target_node: id, code: '', enabled: false })
  const stored = await reel.mcp('director_code', { target_node: id, code: 'director.group.add(new THREE.AxesHelper(1))' })
  expect(stored.status).toBe('storedUntrusted')
  await expect(reel.mcp('director_code', { target_node: 'x-1' })).rejects.toThrow(/no director node/)
  await openEditor(reel, id)
  await openNav(page, 'code')
  await expect(page.locator('.d3c-chip').first()).toHaveText(T('d3c.status.storedUntrusted'))
  await expect(page.locator('.d3c-code')).toHaveValue('director.group.add(new THREE.AxesHelper(1))')
  await page.locator('.d3c-hint button').click()
  await page.locator('.d3c-trust .is-primary').click()
  await expect(page.locator('.d3c-chip').first()).toHaveText(T('d3c.status.running'))
  const running = await reel.mcp('director_code', { target_node: id, code: 'let t = 0\ndirector.onFrame((dt) => { t += dt })\nreturn () => {}' })
  expect(running.status).toBe('running')
  await expect(page.locator('.d3c-chip').nth(1)).toHaveText(T('d3c.mcp.debugging'))
  const failed = await reel.mcp('director_code', { target_node: id, code: 'director.nope()' })
  expect(failed.status).toBe('error')
  expect(failed.error).toMatch(/nope/)
  await expect(page.locator('.d3c-error')).toContainText('nope')
})
