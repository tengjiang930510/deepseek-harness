/** Literal Web MCP imports and request tool namespace isolation. */
import { z } from 'zod'
import { expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { readSharedMcp, sharedMcpToolNames, initializeSharedMcp } from '../src/shared-mcp.ts'

const config = { serverName: 'maps', transport: 'streamable-http', url: 'https://maps.example.test/mcp' }
const patch = (rows: unknown[]) => JSON.stringify([{ insert: rows }])
const entry = { id: 'maps', name: '@deepseek-ai/dsh-mcp-manager/server', config }

it('imports only selected servers and offers on-demand servers eagerly', () => {
  const result = readSharedMcp(patch([entry, { ...entry, id: 'other', config: { ...config, serverName: 'other' } }]), ['maps'])
  expect(result).toHaveLength(1)
  expect(result[0]).toMatchObject({ name: 'maps', config: { transport: 'streamable-http', url: config.url, toolLoading: 'eager' } })
})

it('honors row disablement and replacement config', () => {
  expect(() => readSharedMcp(patch([entry, { id: 'maps', disabled: true }]), ['maps'])).toThrow('exactly one enabled')
  expect(readSharedMcp(patch([entry, { id: 'maps', config: { ...config, url: 'https://new.example.test' } }]), ['maps'])[0]?.config.url).toBe('https://new.example.test')
})

it('imports manager entries and refuses disabled or ambiguous servers', () => {
  const manager = { id: 'mcp-manager', config: { servers: { maps: config } } }
  expect(readSharedMcp(patch([manager]), ['maps'])).toHaveLength(1)
  expect(() => readSharedMcp(patch([manager, entry]), ['maps'])).toThrow('exactly one enabled')
  expect(() => readSharedMcp(patch([{ ...manager, config: { servers: { maps: { ...config, enabled: false } } } }]), ['maps'])).toThrow()
})

it('does not evaluate JavaScript in unrelated profile settings', () => {
  const source = `- id: unrelated\n  config:\n    model: !!js process.exit(99)\n- insert:\n    - id: maps\n      name: '@deepseek-ai/dsh-mcp-manager/server'\n      config:\n        serverName: maps\n        transport: streamable-http\n        url: https://maps.example.test/mcp\n`
  expect(readSharedMcp(source, ['maps'])).toHaveLength(1)
  expect(() => readSharedMcp(source.replace('url: https://maps.example.test/mcp', 'url: !!js process.exit(99)'), ['maps'])).toThrow()
})

it('rejects unknown or overlapping namespaces and malformed YAML', () => {
  expect(() => readSharedMcp(patch([entry]), ['missing'])).toThrow()
  expect(() => readSharedMcp(patch([entry]), ['maps__other'])).toThrow()
  expect(() => readSharedMcp('not a patch', ['maps'])).toThrow()
})

it('leaves services and files untouched when sharing is disabled', async () => {
  const ctx = new Context()
  await initializeSharedMcp(ctx, { mcpServers: [], mcpServersJson: '' })
  expect(sharedMcpToolNames(ctx, [])).toEqual([])
  await ctx.fiber.dispose()
})

it('connects imported HTTP servers and exposes only allowed tool namespaces', async () => {
  const { createServer } = await import('node:http')
  const { onTestFinished } = await import('vitest')
  const { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } = await import('@deepseek-ai/dsh-agent-loop-testkit')
  const { default: Manager } = await import('@deepseek-ai/dsh-mcp-manager')
  const ctx = new Context()
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return }
    let body = ''
    for await (const chunk of req) body += String(chunk)
    const message = z.object({ id: z.union([z.string(), z.number()]).optional(), method: z.string(),
      params: z.object({ protocolVersion: z.string().optional() }).passthrough().optional(),
    }).parse(JSON.parse(body))
    if (message.id === undefined) { res.writeHead(202).end(); return }
    const result = message.method === 'initialize'
      ? { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
      : message.method === 'tools/list'
        ? { tools: [{ name: 'lookup', description: 'Look up a location.', inputSchema: { type: 'object', properties: {} } }] }
        : {}
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
  })
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Missing fixture address')
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(Manager)
  await initializeSharedMcp(ctx, { mcpServers: ['maps'], mcpServersJson: JSON.stringify({ maps: { ...config, url: `http://127.0.0.1:${address.port}/mcp` } }) })
  expect(sharedMcpToolNames(ctx, ['maps'])).toEqual(['mcp__maps__lookup'])
  expect(sharedMcpToolNames(ctx, ['other'])).toEqual([])
})

it('resolves per-model subsets, explicit disablement, and inherited MCP permissions without mutating config', async () => {
  const { resolveModelMcpServers } = await import('../src/shared-mcp.ts')
  const base = { provider: 'mock', model: 'model', cwd: '/workspace', tools: ['bash'], maxTokens: 128 }
  const routes = [{ ...base, id: 'maps', mcpServers: ['maps'] }, { ...base, id: 'plain', mcpServers: [] }, { ...base, id: 'inherited' }]
  const result = resolveModelMcpServers(routes, ['maps', 'office'])
  expect(result.map(route => route.mcpServers)).toEqual([['maps'], [], ['maps', 'office']])
  expect(result[0]?.tools).toEqual(['bash'])
  expect(routes[2]).not.toHaveProperty('mcpServers')
})

it('rejects unknown servers, duplicate selections, and MCP tool names that bypass model permissions', async () => {
  const { resolveModelMcpServers } = await import('../src/shared-mcp.ts')
  const base = { id: 'route', provider: 'mock', model: 'model', cwd: '/workspace', tools: [], maxTokens: 128 }
  expect(() => resolveModelMcpServers([{ ...base, mcpServers: ['missing'] }], ['maps'])).toThrow('not loaded')
  expect(() => resolveModelMcpServers([{ ...base, mcpServers: ['maps', 'maps'] }], ['maps'])).toThrow('duplicate')
  expect(() => resolveModelMcpServers([{ ...base, mcpServers: [], tools: ['mcp__maps__lookup'] }], ['maps'])).toThrow('unauthorized MCP tool')
  expect(resolveModelMcpServers([{ ...base, mcpServers: ['maps'], tools: ['mcp__maps__lookup'] }], ['maps'])).toHaveLength(1)
})
