/** Environment-only MCP resolution and redacted configuration failures. */
import { parseEnv } from 'node:util'
import { expect, it } from 'vitest'
import { resolveSharedMcp } from '../src/mcp-config.ts'

const maps = { transport: 'streamable-http', url: 'https://env.example.test/mcp', headers: { Authorization: 'Bearer fixture-only' } }
const resolve = (mcpServersJson: string, mcpServers: string[] = []) => resolveSharedMcp({ mcpServersJson, mcpServers })

it('loads enabled environment servers eagerly and honors the service selection', () => {
  const json = JSON.stringify({ maps, office: { ...maps, url: 'https://office.example.test/mcp' }, stopped: { ...maps, enabled: false } })
  expect(resolve(json).map(entry => entry.name)).toEqual(['maps', 'office'])
  expect(resolve(json, ['office'])).toMatchObject([{ name: 'office', config: { url: 'https://office.example.test/mcp', toolLoading: 'eager' } }])
  expect(() => resolve(json, ['stopped'])).toThrow('exactly one enabled')
  expect(() => resolve(json, ['missing'])).toThrow('exactly one enabled')
})

it.each(['', '  \n ', '{}'])('loads no servers for an empty environment map %j', value => {
  expect(resolve(value)).toEqual([])
  expect(() => resolve(value, ['maps'])).toThrow('exactly one enabled')
})

it.each(['{secret-url', '[]', 'null', '{"maps":false}', '{"maps":{"enabled":"false"}}'])(
  'rejects malformed environment configuration without exposing its contents', value => {
    expect(() => resolve(value)).toThrow('must be a JSON object')
    try { resolve(value) }
    catch (error) { expect(String(error)).not.toContain(value) }
  },
)

it('rejects invalid MCP configurations and overlapping namespaces without exposing credentials', () => {
  expect(() => resolve('{"maps":{"transport":"invalid","password":"fixture-secret"}}')).toThrow('invalid literal configuration')
  expect(() => resolve(JSON.stringify({ maps__other: maps }))).toThrow('without double underscores')
  expect(() => resolve(JSON.stringify({ 'invalid/server': maps }))).toThrow('namespace segments')
})

it('loads readable multiline JSON produced by dotenv parsing', () => {
  const env = parseEnv(`OPENAI_SERVICE_MCP_SERVERS='{\n  "maps": {\n    "transport": "streamable-http",\n    "url": "https://env.example.test/mcp"\n  }\n}'\n`)
  expect(resolve(env.OPENAI_SERVICE_MCP_SERVERS ?? '')).toMatchObject([{ name: 'maps', config: { url: maps.url } }])
})
