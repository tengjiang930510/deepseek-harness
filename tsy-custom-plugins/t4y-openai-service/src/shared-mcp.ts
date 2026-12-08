/** Startup MCP registration and request tool authorization. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-mcp-manager'
import type { Config, ModelRoute, ResolvedModelRoute } from './config.ts'
import { resolveSharedMcp } from './mcp-config.ts'
export { readSharedMcp } from './mcp-config.ts'

/**
 * Register the environment configuration through the manager's lifecycle-owned registration API.
 * @param ctx - OpenAI plugin context; manager disposal owns imported server shutdown.
 * @param config - Environment JSON and optional server selection.
 * @returns Connected server names for request authorization; failed connections reject activation.
 */
export async function initializeSharedMcp(ctx: Context, config: Pick<Config, 'mcpServers' | 'mcpServersJson'>): Promise<string[]> {
  if (new Set(config.mcpServers).size !== config.mcpServers.length) throw new Error('mcpServers must not contain duplicates.')
  const entries = resolveSharedMcp(config)
  if (entries.length === 0) return []
  const manager = ctx.get('mcpManager')
  if (manager === undefined) throw new Error('Shared MCP requires the openai-mcp-manager profile entry.')
  for (const entry of entries) ctx.effect(() => manager.register(entry.name, entry.config))
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort())
  await manager.whenSettled(lifetime.signal)
  for (const { name } of entries) {
    const state = manager.list().find(server => server.name === name)?.status.state
    if (state !== 'connected') throw new Error(`Shared MCP server ${name} is not connected (${state ?? 'missing'}). Check its credentials and endpoint.`)
  }
  return entries.map(entry => entry.name)
}

/**
 * Resolve actual registered tool names in the allowed MCP namespaces, including normalized long tool names.
 * @param ctx - Service context with the unrestricted inherited registry.
 * @param servers - Authorized server names, validated during startup.
 * @returns Currently registered names; callers snapshot them into each request's tool restriction.
 */
export function sharedMcpToolNames(ctx: Context, servers: readonly string[]): string[] {
  if (servers.length === 0) return []
  return ctx.tools.getAll().map(tool => tool.name).filter(name => servers.some(server => name.startsWith(`mcp__${server}__`)))
}

/**
 * Resolve route MCP permissions against the service's loaded server set before accepting requests.
 * @param models - Model routes; omitted MCP selections inherit the loaded set and empty arrays disable MCP.
 * @param available - Servers admitted by the service-wide selection and successfully connected.
 * @returns Copied routes with explicit MCP selections; ordinary tool permissions are preserved.
 * @throws If a route references an unavailable server, duplicates a name, or names an unauthorized MCP tool.
 */
export function resolveModelMcpServers(models: readonly ModelRoute[], available: readonly string[]): ResolvedModelRoute[] {
  return models.map(model => {
    const mcpServers = model.mcpServers === undefined ? [...available] : [...model.mcpServers]
    if (new Set(mcpServers).size !== mcpServers.length) throw new Error(`Model ${model.id} has duplicate mcpServers.`)
    for (const server of mcpServers) {
      if (!available.includes(server)) throw new Error(`Model ${model.id} references MCP server ${server}, which is not loaded. Check .env and the service-wide MCP selection.`)
    }
    for (const tool of model.tools) {
      if (tool.startsWith('mcp__') && !mcpServers.some(server => tool.startsWith(`mcp__${server}__`))) {
        throw new Error(`Model ${model.id} lists an unauthorized MCP tool in tools; authorize its server through models[].mcpServers.`)
      }
    }
    return { ...model, mcpServers }
  })
}
