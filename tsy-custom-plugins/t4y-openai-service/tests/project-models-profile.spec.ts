/** Real source-profile startup cleans local models and picks up subsequent project edits. */
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { parseDocument } from 'yaml'
import { startOpenAiProfile } from './profile/fixture.ts'

it('uses current project models across source restarts while retaining unrelated local settings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openai-project-startup-'))
  const home = join(root, '.dsh')
  const profile = join(home, 'profiles/openai')
  const localFile = join(profile, 'cordis.patch.yml')
  const projectFile = join(root, 'project.yml')
  const overlay = join(root, 'overlay.yml')
  const project = (id: string) => JSON.stringify([{ insert: [{ id: 'openai-server', name: 't4y-openai-service', config: {
    models: [{ id, provider: 'fixture', model: 'fixture', tools: [], mcpServers: [], maxTokens: 128 }],
  } }] }])
  let server: Awaited<ReturnType<typeof startOpenAiProfile>> | undefined
  try {
    await mkdir(profile, { recursive: true })
    await writeFile(localFile, JSON.stringify([{ id: 'openai-server', config: {
      models: [{ id: 'stale-model', provider: 'fixture', model: 'fixture', tools: [], maxTokens: 128 }],
      maxConcurrent: 3, mcpServersJson: '{}', fileUpload: { enabled: false },
    } }]))
    await writeFile(projectFile, project('project-first'))
    await writeFile(overlay, JSON.stringify([
      { id: 'openai-webserver', config: { host: '127.0.0.1', port: 0 } },
      { id: 'openai-project-models', config: { projectConfigPath: projectFile } },
    ]))
    const env = { DSH_HOME: home, DSH_EXAMPLE_MODE: 'src' }
    server = await startOpenAiProfile(root, overlay, env, true)
    let response = await fetch(`${server.base}/v1/models`)
    expect(await response.json()).toMatchObject({ data: [{ id: 'project-first' }] })
    expect(server.output()).not.toContain('ZodError')
    const local = parseDocument(await readFile(localFile, 'utf8')).toJS()
    expect(local[0].config).not.toHaveProperty('models')
    expect(local[0].config.maxConcurrent).toBe(3)
    await server.close()
    server = undefined
    await writeFile(projectFile, project('project-second'))
    server = await startOpenAiProfile(root, overlay, env, true)
    response = await fetch(`${server.base}/v1/models`)
    expect(await response.json()).toMatchObject({ data: [{ id: 'project-second' }] })
    expect(server.output()).not.toContain('ZodError')
    expect(parseDocument(await readFile(localFile, 'utf8')).toJS()[0].config.maxConcurrent).toBe(3)
  } finally {
    await server?.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('completes a chat through a project provider missing from the local provider dictionary', async () => {
  const { createServer } = await import('node:http')
  const { z } = await import('zod')
  const root = await mkdtemp(join(tmpdir(), 'openai-provider-startup-'))
  const home = join(root, '.dsh')
  const profile = join(home, 'profiles/openai')
  const calls: { model: string; authorized: boolean }[] = []
  const upstream = createServer((req, res) => {
    const handle = async () => {
      let text = ''
      for await (const chunk of req) text += String(chunk)
      const body = z.object({ model: z.string() }).passthrough().parse(JSON.parse(text))
      calls.push({ model: body.model, authorized: req.headers.authorization === 'Bearer fixture-only' })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const base = { id: 'fixture-response', object: 'chat.completion.chunk', created: 0, model: body.model }
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'PROVIDER_OK' }, finish_reason: null }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 } })}\n\n`)
      res.end('data: [DONE]\n\n')
    }
    void handle().catch(() => { res.writeHead(500).end() })
  })
  let server: Awaited<ReturnType<typeof startOpenAiProfile>> | undefined
  try {
    await new Promise<void>((resolve, reject) => { upstream.once('error', reject); upstream.listen(0, '127.0.0.1', resolve) })
    const address = upstream.address()
    if (address === null || typeof address === 'string') throw new Error('Missing upstream fixture address')
    const baseURL = `http://127.0.0.1:${address.port}/v1`
    const model = { id: 'fixture-model', contextWindow: 32768, maxTokens: 1024, input: ['text'] }
    await mkdir(profile, { recursive: true })
    const localFile = join(profile, 'cordis.patch.yml')
    await writeFile(localFile, JSON.stringify([
      { id: 'llm-pi-ai', config: { providers: { aliyun: { api: 'openai-completions', baseURL, apiKeyEnv: 'UNUSED_ALIAS_KEY', models: [model] } } } },
      { id: 'openai-server', config: { maxConcurrent: 3, mcpServersJson: '{}', fileUpload: { enabled: false } } },
    ]))
    const projectFile = join(root, 'models.yml')
    const providerFile = join(root, 'providers.yml')
    await writeFile(projectFile, JSON.stringify([{ insert: [{ id: 'openai-server', name: 't4y-openai-service', config: {
      models: [{ id: 'harness', provider: 'qwen-token-plan', model: model.id, tools: [], mcpServers: [], maxTokens: 128 }],
    } }] }]))
    await writeFile(providerFile, JSON.stringify([{ id: 'llm-pi-ai', config: { providers: {
      'qwen-token-plan': { api: 'openai-completions', baseURL, apiKeyEnv: 'FIXTURE_QWEN_KEY', models: [model] },
    } } }]))
    const overlay = join(root, 'overlay.yml')
    await writeFile(overlay, JSON.stringify([
      { id: 'openai-webserver', config: { host: '127.0.0.1', port: 0 } },
      { id: 'openai-project-models', config: { projectConfigPath: projectFile, providerConfigPath: providerFile } },
    ]))
    server = await startOpenAiProfile(root, overlay, { DSH_HOME: home, DSH_EXAMPLE_MODE: 'src', FIXTURE_QWEN_KEY: 'fixture-only' }, true)
    const response = await fetch(`${server.base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'harness', messages: [{ role: 'user', content: 'Reply PROVIDER_OK without tools.' }] }),
    })
    const body = await response.text()
    expect(response.status, body + server.output()).toBe(200)
    expect(JSON.parse(body)).toMatchObject({ choices: [{ message: { content: 'PROVIDER_OK' } }] })
    expect(calls).toEqual([{ model: 'fixture-model', authorized: true }])
    const local = parseDocument(await readFile(localFile, 'utf8')).toJS()
    expect(Object.keys(local[0].config.providers)).toEqual(['aliyun'])
    expect(server.output()).not.toContain('NO_ADAPTER')
    expect(server.output()).not.toContain('ZodError')
  } finally {
    await server?.close()
    upstream.closeAllConnections()
    if (upstream.listening) await new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()))
    await rm(root, { recursive: true, force: true })
  }
})
