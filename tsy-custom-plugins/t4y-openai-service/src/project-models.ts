/** Fill missing model routes from the project bundle before Loader interpolation and Config validation. */
import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { applyEntryPatches } from '@deepseek-ai/cordis-plugin-include'
import z from '@deepseek-ai/schemastery'
import { z as json } from 'zod'

/** Loader identity. */
export const name = 'openai-project-models'
/** Loader must own interpolation before this plugin contributes missing values. */
export const inject = ['loader']
/** Project bundle source whose model list is inherited after local cleanup. */
export const Config = z.object({
  projectConfigPath: z.string().default(resolve(import.meta.dirname, '../cordis.patch.yml')),
  providerConfigPath: z.string().default(resolve(import.meta.dirname, '../../t4y-model-defaults/cordis.patch.yml')),
})

declare module '@deepseek-ai/cordis' {
  interface Services {
    /** Readiness barrier for the OpenAI entry's project model defaults. */
    openaiProjectModels: { ready: true }
  }
}

/**
 * Fill project models and missing project providers on their own Loader entries, never nested plugin configs.
 * An omitted entry config is an empty mapping; missing models inherit the project list.
 * @param ctx - Plugin owner; unloading removes the config hook and readiness barrier.
 * @param config - Project model and provider bundle paths; the ordinary Loader evaluates their expressions.
 */
export function apply(ctx: Context, config: { projectConfigPath: string; providerConfigPath: string }): void {
  const entries = applyEntryPatches([], loadOverlayPatches('dsh openai', config.projectConfigPath)).data
  const entry = entries.find(entry => entry.id === 'openai-server')
  const project = json.object({ models: json.array(json.unknown()).min(1) }).passthrough().parse(entry?.config)
  const providerPatch = loadOverlayPatches('dsh openai', config.providerConfigPath).findLast(patch => patch.id === 'llm-pi-ai' && patch.config !== undefined)
  const defaults = json.object({ providers: json.record(json.string(), json.unknown()) }).parse(providerPatch?.config)
  ctx.on('internal/config', (fiber, next) => {
    const raw: unknown = next()
    const entry = fiber.entry
    if (entry === undefined || fiber.parent.fiber?.entry === entry) return raw
    if (entry.options.id !== 'openai-server' && entry.options.id !== 'llm-pi-ai') return raw
    const settings = json.record(json.string(), json.unknown()).parse(raw === undefined ? {} : raw)
    if (entry.options.id === 'llm-pi-ai') {
      const local = json.record(json.string(), json.unknown()).parse(settings.providers ?? {})
      return { ...settings, providers: { ...structuredClone(defaults.providers), ...local } }
    }
    const missingModels = settings.models === undefined
    const missingProgress = settings.mcpProgress === undefined && project.mcpProgress !== undefined
    if (!missingModels && !missingProgress) return raw
    return { ...settings,
      ...missingModels ? { models: structuredClone(project.models) } : {},
      ...missingProgress ? { mcpProgress: structuredClone(project.mcpProgress) } : {},
    }
  })
  ctx.provide('openaiProjectModels', { ready: true })
}
