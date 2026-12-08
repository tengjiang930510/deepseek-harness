/** Validate environment MCP maps and literal Web declarations for dotenv mirroring. */
import { load, DEFAULT_SCHEMA, Type } from 'js-yaml'
import { z } from 'zod'
import schema from '@deepseek-ai/schemastery'
import { Config as ServerConfig } from '@deepseek-ai/dsh-mcp-manager/server'
import type { Config } from './config.ts'

const row = z.object({
  id: z.string().optional(), name: z.string().optional(), disabled: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(), insert: z.array(z.unknown()).optional(),
}).passthrough()
const inertSchema = DEFAULT_SCHEMA.extend([
  new Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: () => ({ unsupportedJavaScript: true }) }),
])

/**
 * Read selected literal MCP rows and manager entries, respecting later row edits and disabled flags.
 * @param source - Web profile patch YAML; JavaScript tags remain inert and cannot configure a selected MCP.
 * @param names - Explicitly authorized names; omission selects every enabled declaration.
 * @returns Validated server registrations; on-demand entries are offered eagerly in the service.
 * @throws If selected entries are absent, disabled, duplicated, or invalid.
 */
export function readSharedMcp(source: string, names?: readonly string[]) {
  const rows = new Map<string, z.infer<typeof row>>()
  const visit = (values: unknown[]): void => {
    for (const value of values) {
      const parsed = row.parse(value)
      if (parsed.id !== undefined) rows.set(parsed.id, { ...rows.get(parsed.id), ...parsed })
      if (parsed.insert !== undefined) visit(parsed.insert)
    }
  }
  try { visit(z.array(z.unknown()).parse(load(source, { schema: inertSchema }))) }
  catch (error) { throw new Error('Shared MCP source must be a valid literal Web profile patch.') }
  const candidates = new Map<string, unknown[]>()
  const add = (name: string, config: unknown): void => {
    const found = candidates.get(name) ?? []
    found.push(config)
    candidates.set(name, found)
  }
  for (const entry of rows.values()) {
    if (entry.disabled === true || entry.config === undefined) continue
    if (entry.name === '@deepseek-ai/dsh-mcp-manager/server') {
      const serverName = entry.config.serverName
      if (typeof serverName === 'string') add(serverName, entry.config)
    } else if (entry.name === '@deepseek-ai/dsh-mcp-manager' || entry.id === 'mcp-manager') {
      const servers = z.record(z.string(), z.record(z.string(), z.unknown())).parse(entry.config.servers ?? {})
      for (const [serverName, { enabled, ...config }] of Object.entries(servers)) {
        if (enabled !== false) add(serverName, { ...config, serverName })
      }
    }
  }
  return resolveEntries(candidates, names)
}

function resolveEntries(candidates: ReadonlyMap<string, unknown[]>, names?: readonly string[]) {
  return [...names ?? candidates.keys()].map(name => {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(name) || name.includes('__')) throw new Error('Shared MCP names must be unique namespace segments without double underscores.')
    const values = candidates.get(name)
    if (values?.length !== 1) throw new Error(`Shared MCP server ${name} must have exactly one enabled configuration.`)
    let resolved: ReturnType<typeof ServerConfig>
    try { resolved = schema.resolve(values[0], ServerConfig, {})[0] }
    catch (error) { throw new Error(`Shared MCP server ${name} has invalid literal configuration.`) }
    const { serverName, ...config } = resolved
    return { name: serverName, config: { ...config, toolLoading: 'eager' as const } }
  })
}

/**
 * Resolve only the environment JSON map; no profile or snapshot files are read or written.
 * @param config - Environment JSON and service-wide server selection.
 * @returns Validated eager registrations; a blank value or empty object loads no servers.
 * @throws On malformed JSON, invalid server configuration, or a missing selected server; credentials are redacted.
 */
export function resolveSharedMcp(config: Pick<Config, 'mcpServersJson' | 'mcpServers'>) {
  let servers: Record<string, { enabled?: boolean | undefined } & Record<string, unknown>>
  try {
    servers = z.record(z.string(), z.object({ enabled: z.boolean().optional() }).passthrough())
      .parse(JSON.parse(config.mcpServersJson.trim() === '' ? '{}' : config.mcpServersJson))
  } catch (error) {
    throw new Error('OPENAI_SERVICE_MCP_SERVERS must be a JSON object mapping server names to literal MCP configurations.')
  }
  const candidates = new Map<string, unknown[]>()
  for (const [serverName, { enabled, ...entry }] of Object.entries(servers)) {
    if (enabled !== false) candidates.set(serverName, [{ ...entry, serverName }])
  }
  return resolveEntries(candidates, config.mcpServers.length === 0 ? undefined : config.mcpServers)
}
