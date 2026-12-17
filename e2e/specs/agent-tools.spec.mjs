import { nodeOf, nodesOf, waitJob } from '../lib/fake.mjs'
import { expect, test } from '../lib/fixtures.mjs'
import { makeScript } from '../lib/story.mjs'

const CASES = [
  { tool: 'angles', source: 'image', params: { horizontal: 90, vertical: 30, zoom: 8 }, check: (j) => expect(JSON.stringify(j.prompt)).toContain('<qma> right side view elevated shot close-up') },
  { tool: 'cutout', source: 'image', check: (j) => expect(j.classes).toContain('RemoveBackground') },
  { tool: 'layers', source: 'image', params: { count: 3 }, check: (j) => expect(nodeOf(j, 'EmptyQwenImageLayeredLatentImage').inputs.layers).toBe(3) },
  { tool: 'outpaint', source: 'image', params: { ratio: '1:1' }, check: (j) => expect(nodeOf(j, 'ImagePadForOutpaint').inputs.top + nodeOf(j, 'ImagePadForOutpaint').inputs.bottom).toBe(560) },
  { tool: 'panorama', source: 'image', check: (j) => expect(nodesOf(j, 'EmptyLatentImage').some((n) => n.inputs.width === 2048 && n.inputs.height === 1024)).toBe(true) },
  { tool: 'relight', source: 'image', params: { direction: 'right', tone: 'cool' }, check: (j) => expect(j.classes).toContain('TextEncodeQwenImage21') },
  { tool: 'scene', source: 'image', params: { scene: 'multi_camera_grid_9' }, check: (j) => expect(j.classes).toContain('SaveImage') },
  { tool: 'replace_text', source: 'image', params: { from: 'OPEN', to: 'CLOSED' }, check: (j) => expect(JSON.stringify(j.prompt)).toContain('the text \\"OPEN\\" to \\"CLOSED\\"') },
  { tool: 'upscale', source: 'image', params: { factor: 2 }, check: (j) => expect(nodeOf(j, 'ImageScaleBy').inputs.scale_by).toBe(0.5) },
  { tool: 'extract_audio', source: 'video', output: 'audio', check: (j) => expect(nodeOf(j, 'SaveAudio').inputs.audio[1]).toBe(1) },
  { tool: 'mute_video', source: 'video', check: (j) => expect(nodeOf(j, 'CreateVideo').inputs.audio).toBeUndefined() },
  { tool: 'trim_video', source: 'video', params: { start: 1, duration: 2 }, check: (j) => expect(nodeOf(j, 'Video Slice').inputs).toMatchObject({ start_time: 1, duration: 2 }) },
  { tool: 'video_upscale', source: 'video', params: { long: 1280 }, check: (j) => expect(nodeOf(j, 'ComfyReelUpscaleFrames').inputs).toMatchObject({ width: 1280, height: 720 }) },
  { tool: 'separate_audio', source: 'audio', params: { stem: 'vocals' }, check: (j) => expect(nodeOf(j, 'SaveAudio').inputs.audio).toEqual(['s1', 3]) },
  { tool: 'separate_audio', source: 'audio', params: { stem: 'instrumental' }, check: (j) => expect(nodesOf(j, 'AudioMerge')).toHaveLength(2) },
  { tool: 'separate_audio', source: 'video', params: { stem: 'sfx', sound: 'Dog Bark' }, check: (j) => expect(nodeOf(j, 'SAMAudioTextSeparator').inputs.description).toBe('dog bark') },
]

for (const c of CASES) {
  test(`apply_tool ${c.tool} ${JSON.stringify(c.params ?? {})}`, async ({ reel }) => {
    await reel.start()
    const src = await reel.media(c.source)
    const { id } = await reel.mcp('apply_tool', { id: src.id, tool: c.tool, params: c.params ?? {}, prompt: `keep it simple ${reel.tag}` })
    const info = await reel.info(id)
    expect(info.tool ?? info.type).toBeTruthy()
    await reel.mcp('run_nodes', { ids: [id] })
    const job = await waitJob(src.token)
    expect(job.status, JSON.stringify(job.error)).toBe('success')
    c.check(job)
    const done = await reel.done(id)
    expect(done.outputs.length).toBeGreaterThan(0)
  })
}

test('apply_tool remove_subtitles runs the pieces on the target and merges here', async ({ reel }) => {
  await reel.start()
  const src = await reel.media('video')
  const { id } = await reel.mcp('apply_tool', { id: src.id, tool: 'remove_subtitles', params: {} })
  await reel.mcp('run_nodes', { ids: [id] })
  const job = await waitJob(src.token)
  expect(job.classes).toContain('VideoTemporalCrop')
  expect(nodeOf(job, 'VideoTemporalCrop').inputs).toMatchObject({ start_frame: 0, length: 96 })
  const done = await reel.done(id, { timeout: 120 })
  expect(done.outputs[0]).toContain('nosub')
})

test('apply_tool remove_object finds the target first', async ({ reel }) => {
  await reel.start()
  const src = await reel.media('video')
  const { id } = await reel.mcp('apply_tool', { id: src.id, tool: 'remove_object', params: { target: 'red cup' } })
  await reel.mcp('run_nodes', { ids: [id] })
  const jobs = await waitJob(src.token, { count: 2, timeout: 60000 })
  expect(jobs.flatMap((j) => j.classes)).toContain('SAM3_Detect')
  await reel.done(id, { timeout: 120 })
})

test('read_text returns a long text node in parts', async ({ reel }) => {
  await reel.start()
  const body = 'a'.repeat(6000) + 'b'.repeat(2500)
  const { id } = await reel.mcp('add_node', { kind: 'text', text: body })
  const listed = (await reel.mcp('get_canvas')).nodes.find((n) => n.id === id)
  expect([listed.text.length, listed.text_length]).toEqual([2000, 8500])
  const first = await reel.mcp('read_text', { id })
  expect([first.length, first.text, first.next_offset]).toEqual([8500, 'a'.repeat(6000), 6000])
  const rest = await reel.mcp('read_text', { id, offset: first.next_offset })
  expect([rest.text, rest.next_offset]).toEqual(['b'.repeat(2500), undefined])
})

test('read_script lists a storyboard and returns the chosen shots; get_canvas takes ids', async ({ reel }) => {
  await reel.start()
  const id = await makeScript(reel, 3, { aspect_ratio: '9:16' })
  const text = await reel.add('text', { text: `note ${reel.tag}` })
  const list = await reel.mcp('read_script', { id })
  expect([list.title, list.aspect_ratio, list.characters, list.shots.map((s) => [s.number, s.duration])])
    .toEqual([`雪夜 ${reel.tag}`, '9:16', [{ id: 'c1', name: '小狐狸', description: `橙色的小狐狸 ${reel.tag}` }], [[1, 5], [2, 6], [3, 7]]])
  expect(list.shots[0].shot_size).toBeUndefined()
  const { shots } = await reel.mcp('read_script', { id, shots: ['3', list.shots[0].key] })
  expect(shots.map((s) => [s.number, s.shot_size, s.camera, s.image_prompt])).toEqual([[3, '特写', '推', `first frame 3 ${reel.tag}`], [1, '中景', '推', `first frame 1 ${reel.tag}`]])
  expect(shots[1].dialogue).toBe('小狐狸：你好！')
  await expect(reel.mcp('read_script', { id, shots: ['9'] })).rejects.toThrow('use shot numbers or keys from the script: 1, 2, 3')
  await expect(reel.mcp('read_script', { id: text })).rejects.toThrow('is of type text, not a storyboard script node')
  const canvas = await reel.mcp('get_canvas', { ids: [id] })
  expect([canvas.nodes.map((n) => n.id), canvas.nodes[0].script.shots, canvas.links]).toEqual([[id], 3, []])
})
