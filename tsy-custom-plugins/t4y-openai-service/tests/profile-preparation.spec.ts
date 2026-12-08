/** Local profile cleanup and project defaults through the real Loader validation chain. */
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseDocument } from 'yaml'
import { afterEach, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { Config as ServiceConfig } from '../src/config.ts'
import { clearLocalModelOverrides, stripLocalModels } from '../src/profile-preparation.ts'
import * as ProjectModels from '../src/project-models.ts'

const roots: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})
async function directory() {
  const path = await mkdtemp(join(tmpdir(), 'openai-model-defaults-'))
  roots.push(path)
  return path
}

const local = `# local settings\n- id: openai-server\n  config:\n    maxConcurrent: 3\n    models:\n      - id: old-model\n        mcpServers: [old-server]\n    mcpServers: []\n- id: unrelated\n  config:\n    models: [keep-this]\n    token: 'fixture-secret'\n    route: !!js process.env.TEST_PROVIDER\n`

it('removes only the OpenAI models field, retaining other settings, tags and comments', () => {
  const result = stripLocalModels(local)
  expect(result).not.toContain('old-model')
  expect(result).toContain('# local settings')
  expect(result).toContain('!!js process.env.TEST_PROVIDER')
  const parsed = parseDocument(result).toJS()
  expect(parsed[0].config).toEqual({ maxConcurrent: 3, mcpServers: [] })
  expect(parsed[1].config.models).toEqual(['keep-this'])
  expect(stripLocalModels(result)).toBe(result)
})

it('handles inserted rows and nested groups, and refuses invalid or dependent-alias edits', () => {
  expect(stripLocalModels('- insert:\n    - id: openai-server\n      config: {models: [old], maxSteps: 9}\n')).not.toContain('old')
  expect(stripLocalModels('- id: group\n  group: true\n  config:\n    - id: openai-server\n      config: {models: [old]}\n')).not.toContain('old')
  expect(() => stripLocalModels('[invalid')).toThrow()
  expect(() => stripLocalModels('- id: openai-server\n  config:\n    models: &old [old]\n    keep: *old\n')).toThrow('aliases')
})

it('backs up the original once, is idempotent, and leaves missing or invalid profiles untouched', async () => {
  const root = await directory()
  expect(await clearLocalModelOverrides(root)).toBeUndefined()
  const path = join(root, 'cordis.patch.yml')
  await writeFile(path, local)
  const backup = await clearLocalModelOverrides(root)
  expect(backup).toBeDefined()
  if (backup === undefined) throw new Error('Missing cleanup backup')
  expect(await readFile(backup, 'utf8')).toBe(local)
  expect(await clearLocalModelOverrides(root)).toBeUndefined()
  expect((await readdir(root)).filter(name => name.includes('before-project-models'))).toHaveLength(1)
  await writeFile(path, '[invalid')
  await expect(clearLocalModelOverrides(root)).rejects.toThrow()
  expect(await readFile(path, 'utf8')).toBe('[invalid')
})

it('fills models before interpolation and validation without losing other local settings', async () => {
  const root = await directory()
  const path = join(root, 'project.yml')
  await writeFile(path, `- insert:\n    - id: openai-server\n      name: fixture\n      config:\n        mcpProgress:\n          mergeWindowMs: 250\n        models:\n          - id: project-model\n            provider: !!js process.platform\n            model: fixture\n            tools: []\n            mcpServers: []\n            maxTokens: 128\n`)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Loader)
  await ctx.plugin(ProjectModels, { projectConfigPath: path })
  const observed: { models: string[]; maxConcurrent: number; provider: string }[] = []
  const nestedConfigs: unknown[] = []
  const progressPolicies: unknown[] = []
  ctx.loader.builtins.fixture = { name: 'model-consumer', Config: ServiceConfig, async apply(_ctx: Context, config: ServiceConfig) {
    progressPolicies.push(config.mcpProgress)
    observed.push({ models: config.models.map(model => model.id), maxConcurrent: config.maxConcurrent, provider: config.models[0]?.provider ?? '' })
    await _ctx.plugin({ name: 'nested-without-config', apply(_child: Context, config: unknown) { nestedConfigs.push(config) } })
    await _ctx.plugin({ name: 'nested-with-config', apply(_child: Context, config: unknown) { nestedConfigs.push(config) } }, { keep: true })
  } }
  ctx.loader.builtins.include = Include
  const consumer = join(root, 'consumer.yml')
  await writeFile(consumer, JSON.stringify([{ id: 'openai-server', name: 'cordis:fixture', inject: ['openaiProjectModels'], config: { maxConcurrent: 3 } }]))
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(consumer).href } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  expect(observed).toEqual([{ models: ['project-model'], maxConcurrent: 3, provider: process.platform }])
  expect(nestedConfigs).toEqual([undefined, { keep: true }])
  expect(progressPolicies[0]).toMatchObject({ mergeWindowMs: 250 })
  const row = [...ctx.loader.entries()].find(entry => entry.options.id === 'openai-server')
  if (row?.fiber === undefined) throw new Error('Missing consumer fiber')
  const resolved: unknown = row.fiber.resolveConfig(undefined)
  expect(resolved).toMatchObject({ models: [{ id: 'project-model' }] })
})

it('backfills project providers without replacing local provider definitions', async () => {
  const root = await directory()
  const models = join(root, 'models.yml')
  const providers = join(root, 'providers.yml')
  await writeFile(models, JSON.stringify([{ insert: [{ id: 'openai-server', name: 'fixture', config: { models: [{ id: 'project-model' }] } }] }]))
  await writeFile(providers, JSON.stringify([{ id: 'llm-pi-ai', config: { providers: {
    'qwen-token-plan': { apiKeyEnv: 'PROJECT_KEY' }, shared: { apiKeyEnv: 'PROJECT_SHARED' },
  } } }]))
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Loader)
  await ctx.plugin(ProjectModels, { projectConfigPath: models, providerConfigPath: providers })
  const observed: unknown[] = []
  ctx.loader.builtins.provider = { name: 'provider-consumer', apply(_ctx: Context, config: unknown) { observed.push(config) } }
  ctx.loader.builtins.include = Include
  const consumer = join(root, 'consumer.yml')
  await writeFile(consumer, JSON.stringify([{ id: 'llm-pi-ai', name: 'cordis:provider', inject: ['openaiProjectModels'], config: {
    keep: true, providers: { aliyun: { apiKeyEnv: 'LOCAL_KEY' }, shared: { apiKeyEnv: 'LOCAL_SHARED' } },
  } }]))
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(consumer).href } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  expect(observed).toEqual([{ keep: true, providers: {
    'qwen-token-plan': { apiKeyEnv: 'PROJECT_KEY' }, aliyun: { apiKeyEnv: 'LOCAL_KEY' }, shared: { apiKeyEnv: 'LOCAL_SHARED' },
  } }])
})
