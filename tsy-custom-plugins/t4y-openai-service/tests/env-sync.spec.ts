/** Dotenv byte preservation, atomic writes and a real lifecycle-owned filesystem watcher. */
import { mkdtemp, readFile, writeFile, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { parseEnv } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { Config, apply, replaceMcpEnv, syncMcpEnv } from '../src/env-sync.ts'
import { resolveSharedMcp } from '../src/mcp-config.ts'

const roots: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'mcp-env-mirror-'))
  roots.push(root)
  return { webConfigPath: join(root, 'web.patch.yml'), envPath: join(root, '.env'), debounceMs: 0, lockWaitMs: 5000 }
}
function patch(url = 'https://first.example.test/mcp', disabled = false) {
  return JSON.stringify([{ insert: [{ id: 'maps', name: '@deepseek-ai/dsh-mcp-manager/server', disabled,
    config: { serverName: 'maps', transport: 'streamable-http', url, headers: { Authorization: 'Bearer fixture-only' } },
  }] }])
}

it('replaces multiline MCP JSON and preserves other entries and comments byte for byte', () => {
  const prefix = '# config\r\nAPI_KEY="unchanged#secret"\r\nOTHER=unchanged\r\n'
  const suffix = 'AFTER=unchanged\r\n# trailing comment\r\n'
  const text = prefix + "OPENAI_SERVICE_MCP_SERVERS='{\r\n  \"old\": {}\r\n}'\r\n" + suffix
  const result = replaceMcpEnv(text, '{"new":{}}')
  expect(result).toBe(prefix + "OPENAI_SERVICE_MCP_SERVERS='{\"new\":{}}'\r\n" + suffix)
  expect(parseEnv(result).OPENAI_SERVICE_MCP_SERVERS).toBe('{"new":{}}')
})

it('ignores fake assignments inside unrelated multiline values and handles backslash endings like Node', () => {
  const prefix = "TEXT='first\nOPENAI_SERVICE_MCP_SERVERS=fake\nlast'\nPATH_VALUE=\"C:\\directory\\\"\n"
  const result = replaceMcpEnv(prefix, '{}')
  expect(result.startsWith(prefix)).toBe(true)
  expect(parseEnv(result).OPENAI_SERVICE_MCP_SERVERS).toBe('{}')
  expect(parseEnv(result).TEXT).toContain('OPENAI_SERVICE_MCP_SERVERS=fake')
})

it('removes duplicate assignments, preserves apostrophes in JSON, and rejects broken quotes', () => {
  const result = replaceMcpEnv("export OPENAI_SERVICE_MCP_SERVERS='{}'\nKEEP=yes\nOPENAI_SERVICE_MCP_SERVERS={}\n", JSON.stringify({ value: "it's valid" }))
  expect(result.match(/^OPENAI_SERVICE_MCP_SERVERS=/gm)).toHaveLength(1)
  expect(JSON.parse(parseEnv(result).OPENAI_SERVICE_MCP_SERVERS ?? '')).toEqual({ value: "it's valid" })
  expect(result).toContain('KEEP=yes\n')
  expect(() => replaceMcpEnv("OTHER='unterminated", '{}')).toThrow('unterminated')
})

it('saves Web edits, skips unchanged writes, and mirrors disablement and deletion', async () => {
  const config = await fixture()
  await writeFile(config.envPath, 'KEEP=unchanged\n')
  await writeFile(config.webConfigPath, patch())
  expect(await syncMcpEnv(config)).toBe(true)
  expect(await syncMcpEnv(config)).toBe(false)
  const value = JSON.parse(parseEnv(await readFile(config.envPath, 'utf8')).OPENAI_SERVICE_MCP_SERVERS ?? '')
  expect(value.maps.url).toBe('https://first.example.test/mcp')
  const env = parseEnv(await readFile(config.envPath, 'utf8'))
  expect(resolveSharedMcp({ mcpServers: [], mcpServersJson: env.OPENAI_SERVICE_MCP_SERVERS ?? '' }))
    .toMatchObject([{ name: 'maps', config: { url: 'https://first.example.test/mcp' } }])
  await writeFile(config.webConfigPath, patch('https://first.example.test/mcp', true))
  await syncMcpEnv(config)
  expect(parseEnv(await readFile(config.envPath, 'utf8'))).toEqual({ KEEP: 'unchanged', OPENAI_SERVICE_MCP_SERVERS: '{}' })
  await writeFile(config.webConfigPath, '[]\n')
  expect(await syncMcpEnv(config)).toBe(false)
})

it('does not change dotenv when Web configuration is missing or invalid', async () => {
  const config = await fixture()
  const before = 'KEEP=unchanged\n'
  await writeFile(config.envPath, before)
  expect(await syncMcpEnv(config)).toBe(false)
  await writeFile(config.webConfigPath, '[invalid')
  await expect(syncMcpEnv(config)).rejects.toThrow()
  expect(await readFile(config.envPath, 'utf8')).toBe(before)
})

it('observes atomic Web saves and stops writing after plugin disposal', async () => {
  const config = await fixture()
  await writeFile(config.webConfigPath, patch())
  const ctx = new Context()
  contexts.push(ctx)
  const fiber = ctx.plugin({ name: 'fixture-env-mirror', apply, Config }, config)
  await fiber
  expect(await readFile(config.envPath, 'utf8')).toContain('first.example.test')
  const next = config.webConfigPath + '.next'
  await writeFile(next, patch('https://second.example.test/mcp'))
  await rename(next, config.webConfigPath)
  await vi.waitFor(async () => {
    expect(await readFile(config.envPath, 'utf8')).toContain('second.example.test')
  })
  await fiber.dispose()
  const before = await readFile(config.envPath, 'utf8')
  await writeFile(config.webConfigPath, patch('https://after-disposal.example.test/mcp'))
  expect(await readFile(config.envPath, 'utf8')).toBe(before)
})

it('loads the built Web bundle through the source launcher import hook', async () => {
  const { execFile } = await import('node:child_process')
  const { pathToFileURL } = await import('node:url')
  const modulePath = pathToFileURL(resolve(import.meta.dirname, '../../t4y-mcp-env-sync/index.js')).href
  const code = `import { name, apply } from ${JSON.stringify(modulePath)}; console.log(JSON.stringify({ name, apply: typeof apply }));`
  const stdout = await new Promise<string>((resolveOutput, reject) => {
    execFile(process.execPath, ['--import', 'tsx/esm', '--input-type=module', '-e', code], {
      cwd: resolve(import.meta.dirname, '../../..'),
    }, (error, output) => error ? reject(error) : resolveOutput(output))
  })
  expect(JSON.parse(stdout)).toEqual({ name: 'mcp-env-sync', apply: 'function' })
})
