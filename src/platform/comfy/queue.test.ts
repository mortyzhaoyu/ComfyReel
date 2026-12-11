import { afterEach, describe, expect, it, vi } from 'vitest'

const original = vi.mocked(fetch).getMockImplementation()

afterEach(() => {
  vi.mocked(fetch).mockImplementation(original!)
})

function serve(instances: { id: string; enabled: boolean }[], target: string) {
  const sent: { path: string; body?: Record<string, unknown> }[] = []
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input, location.origin).pathname
    sent.push({ path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
    if (path === '/api/comfyreel/instances') return Response.json({ instances })
    if (path === '/api/comfyreel/settings') return Response.json({ 'generation-target': target })
    return Response.json({ prompt_id: 'p1' })
  })
  return sent
}

const GRAPH = { 1: { class_type: 'SaveImage', inputs: {} } }

describe('queuePrompt', () => {
  it('sends to the saved run-on machine from a page that never opened a canvas', async () => {
    vi.resetModules()
    const sent = serve([{ id: 'study', enabled: true }], 'study')
    const { queuePrompt } = await import('./queue')
    expect(await queuePrompt(GRAPH)).toBe('p1')
    const post = sent.find((s) => s.body?.prompt)
    expect(post?.path).toBe('/api/comfyreel/remote/prompt')
    expect(post?.body?.target).toBe('study')
  })

  it('sends every job with fresh output names', async () => {
    vi.resetModules()
    const sent = serve([], 'auto')
    const { queuePrompt } = await import('./queue')
    const graph = { 1: { class_type: 'SaveImage', inputs: { filename_prefix: 'comfyreel/image' } } }
    await queuePrompt(graph)
    await queuePrompt(graph)
    const names = sent.filter((s) => s.body?.prompt).map((s) => (s.body!.prompt as typeof graph)[1].inputs.filename_prefix)
    expect(names).toHaveLength(2)
    for (const name of names) expect(name).toMatch(/^comfyreel\/image_[0-9a-f]{12}$/)
    expect(names[0]).not.toBe(names[1])
    expect(graph[1].inputs.filename_prefix).toBe('comfyreel/image')
  })

  it('stays on this machine when no other machine is registered', async () => {
    vi.resetModules()
    const sent = serve([], 'auto')
    const { queuePrompt } = await import('./queue')
    await queuePrompt(GRAPH)
    expect(sent.find((s) => s.body?.prompt)?.path).toBe('/api/prompt')
  })

  it('shows a LAN job as waiting for its machine while the machine does not answer, and stops when the job is no longer wanted', async () => {
    vi.resetModules()
    vi.useFakeTimers()
    vi.mocked(fetch).mockImplementation(async () => new Response('cannot reach the instance', { status: 502 }))
    const { useUnreachable, waitForFiles } = await import('./queue')
    let wanted = true
    const waiting = waitForFiles('srv:study1:abc', 's9', () => true, () => wanted)
    const failed = waiting.then(() => null, (e: Error) => e.message)
    await vi.advanceTimersByTimeAsync(20000)
    expect(useUnreachable.getState()['srv:study1:abc']).toBe('study1')
    wanted = false
    await vi.advanceTimersByTimeAsync(20000)
    expect(await failed).toBe('cancelled')
    expect(useUnreachable.getState()['srv:study1:abc']).toBeUndefined()
    vi.useRealTimers()
  })

  it('sends a model name its node lists as it is, and the subfolder path only for a name the node lists in a subfolder', async () => {
    vi.resetModules()
    const sent: Record<string, unknown>[] = []
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.origin).pathname
      if (path === '/api/comfyreel/instances') return Response.json({ instances: [] })
      if (path === '/api/comfyreel/settings') return Response.json({})
      if (path === '/comfyreel/model-paths') return Response.json({ 'ema_vae_fp16.safetensors': 'seedvr2/ema_vae_fp16.safetensors', 'qwen_vae.safetensors': 'qwen/qwen_vae.safetensors' })
      if (path === '/api/object_info/SeedVR2LoadVAEModel') return Response.json({ SeedVR2LoadVAEModel: { input: { required: { model: [['ema_vae_fp16.safetensors']] } } } })
      if (path === '/api/object_info/VAELoader') return Response.json({ VAELoader: { input: { required: { vae_name: [['qwen/qwen_vae.safetensors', 'seedvr2/ema_vae_fp16.safetensors']] } } } })
      if (typeof init?.body === 'string') sent.push(JSON.parse(init.body).prompt)
      return Response.json({ prompt_id: 'p1' })
    })
    const { loadModelPaths } = await import('./api')
    const { queuePrompt } = await import('./queue')
    await loadModelPaths()
    await queuePrompt({ 1: { class_type: 'SeedVR2LoadVAEModel', inputs: { model: 'ema_vae_fp16.safetensors' } }, 2: { class_type: 'VAELoader', inputs: { vae_name: 'qwen_vae.safetensors' } } })
    expect(sent[0]).toMatchObject({ 1: { inputs: { model: 'ema_vae_fp16.safetensors' } }, 2: { inputs: { vae_name: 'qwen/qwen_vae.safetensors' } } })
  })

  it('reads the targets once', async () => {
    vi.resetModules()
    const sent = serve([{ id: 'study', enabled: true }], 'auto')
    const { queuePrompt } = await import('./queue')
    await queuePrompt(GRAPH)
    await queuePrompt(GRAPH)
    expect(sent.filter((s) => s.path === '/api/comfyreel/settings')).toHaveLength(1)
  })

  it('hands the progress a LAN machine reports for a running job to the watcher', async () => {
    vi.resetModules()
    vi.mocked(fetch).mockImplementation(async () => Response.json({ 'srv:study1:abc': { status: { completed: false, status_str: 'running', messages: [], progress: 0.25 }, outputs: {} } }))
    const { waitForFiles } = await import('./queue')
    const seen: (number | undefined)[] = []
    await waitForFiles('srv:study1:abc', 's9', (queue) => { seen.push(queue.progress); return false }).catch(() => null)
    expect(seen).toEqual([0.25])
  })
})
