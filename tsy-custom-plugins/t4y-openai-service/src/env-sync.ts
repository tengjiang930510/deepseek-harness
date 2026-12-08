/** Web-profile MCP mirroring into one project dotenv entry, with lifecycle-owned watching. */
import { watch } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { resolveProfileDir } from '@deepseek-ai/dsh-app-boot'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { readSharedMcp } from './mcp-config.ts'

const variable = 'OPENAI_SERVICE_MCP_SERVERS'

/** Configurable source, destination and filesystem coalescing budgets. */
export interface Config {
  /** Literal Web profile patch whose enabled MCP entries are mirrored. */
  webConfigPath: string
  /** Project dotenv file; only the MCP assignment is replaced. */
  envPath: string
  /** Delay that coalesces filesystem notifications, in milliseconds. */
  debounceMs: number
  /** Deadline to serialize cooperating dotenv writers, in milliseconds. */
  lockWaitMs: number
}
/** Defaults remain relative to the installed checkout and current Harness home. */
export const Config: z<Config> = z.object({
  webConfigPath: z.string().default(resolve(resolveProfileDir('web'), 'cordis.patch.yml')),
  envPath: z.string().default(resolve(import.meta.dirname, '../../../.env')),
  debounceMs: z.number().step(1).min(0).max(2147483647).default(100),
  lockWaitMs: z.number().step(1).min(1).max(2147483647).default(10000),
})
/** Loader identity. */
export const name = 'mcp-env-sync'

/**
 * Replace MCP assignments without changing bytes belonging to other dotenv entries.
 * @param content - Existing dotenv text, including comments and multiline quoted values.
 * @param servers - Serialized JSON object whose quotes are escaped for a single-quoted dotenv value.
 * @returns Updated text containing exactly one MCP assignment.
 * @throws If an existing quoted assignment is unterminated; no file has been changed.
 */
export function replaceMcpEnv(content: string, servers: string): string {
  const newline = content.includes('\r\n') ? '\r\n' : '\n'
  const replacement = `${variable}='${servers.replaceAll("'", '\\u0027').replaceAll('\n', newline)}'${newline}`
  const ranges: { start: number; end: number }[] = []
  let position = 0
  while (position < content.length) {
    const start = position
    const lineEnd = content.indexOf('\n', start)
    const end = lineEnd < 0 ? content.length : lineEnd + 1
    const assignment = /^[\t ]*(?:export[\t ]+)?([A-Za-z_][A-Za-z0-9_]*)[\t ]*=[\t ]*/.exec(content.slice(start, end))
    position = end
    if (assignment === null) continue
    const valueStart = start + assignment[0].length
    const quote = content[valueStart]
    if (quote === "'" || quote === '"' || quote === '`') {
      let cursor = valueStart + 1
      while (cursor < content.length) {
        if (content[cursor] === quote) break
        cursor++
      }
      if (cursor === content.length) throw new Error('Cannot update MCP configuration: dotenv has an unterminated quoted value.')
      const closingLineEnd = content.indexOf('\n', cursor)
      position = closingLineEnd < 0 ? content.length : closingLineEnd + 1
    }
    if (assignment[1] === variable) ranges.push({ start, end: position })
  }
  if (ranges.length === 0) return content + (content === '' || content.endsWith('\n') ? '' : newline) + replacement
  let result = ''
  let previous = 0
  for (const [index, range] of ranges.entries()) {
    result += content.slice(previous, range.start) + (index === 0 ? replacement : '')
    previous = range.end
  }
  return result + content.slice(previous)
}

/**
 * Mirror the current enabled Web MCP set into dotenv under an atomic file lock.
 * @param config - Source patch, dotenv destination, and writer lock deadline.
 * @returns Whether dotenv changed; missing source leaves the destination untouched.
 * @throws On invalid MCP configuration or filesystem failure; validation precedes any destination write.
 */
export async function syncMcpEnv(config: Pick<Config, 'webConfigPath' | 'envPath' | 'lockWaitMs'>): Promise<boolean> {
  return await withFileLock(config.envPath, async () => {
    let source: string
    try { source = await readFile(config.webConfigPath, 'utf8') }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
      throw error
    }
    const entries = readSharedMcp(source)
    const servers = Object.fromEntries(entries.map(entry => {
      const config: Record<string, unknown> = { ...entry.config }
      for (const key of config.transport === 'streamable-http' ? ['command', 'args', 'env', 'cwd'] : ['url', 'headers']) delete config[key]
      return [entry.name, config]
    }))
    const json = JSON.stringify(servers, null, 2)
    let before: string
    try { before = await readFile(config.envPath, 'utf8') }
    catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
      before = ''
    }
    const after = replaceMcpEnv(before, json)
    if (after === before) return false
    await writeFileAtomic(config.envPath, after, { mode: 0o600 })
    return true
  }, { waitMs: config.lockWaitMs })
}

/**
 * Watch Web profile saves; unloading stops notifications and drains the current write.
 * @param ctx - Plugin context owning the watcher, timer and serialized writes.
 * @param config - Validated sync paths and budgets.
 * @returns After the initial synchronization and watcher registration.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<void> = Promise.resolve()
  const sync = (): void => {
    pending = pending.then(async () => {
      if (!stopped) await syncMcpEnv(config)
    }).catch(() => {
      ctx.logger.error('MCP configuration was not synchronized to .env; check the Web patch and destination permissions.')
    })
  }
  ctx.effect(() => {
    const watcher = watch(dirname(config.webConfigPath), (_event, filename) => {
      if (filename !== null && filename.toString() !== basename(config.webConfigPath)) return
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => { timer = undefined; sync() }, config.debounceMs)
    })
    watcher.on('error', () => {
      ctx.logger.error('MCP configuration watcher failed; restart the Web service to restore .env synchronization.')
    })
    return async () => {
      stopped = true
      watcher.close()
      if (timer !== undefined) clearTimeout(timer)
      await Promise.allSettled([pending])
    }
  })
  pending = pending.then(async () => { await syncMcpEnv(config) })
  await pending
}
