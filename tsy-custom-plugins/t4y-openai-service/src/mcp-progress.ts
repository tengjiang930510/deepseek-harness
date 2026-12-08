/** Generic MCP progress labels and explicitly selected scalar summaries. */
import z from '@deepseek-ai/schemastery'

/** Administrator-owned presentation policy, independent of MCP connection and tool permissions. */
export interface McpProgressConfig {
  /** Delay before a still-running MCP call gets its own start notice. */
  runningDelayMs: number
  /** Maximum time to collect consecutive same-tool successes; zero disables merging. */
  mergeWindowMs: number
  /** Public tool name to explicitly public top-level argument fields. */
  tools: Record<string, { summaryFields: string[] }>
}

const summaryField = z.transform(z.string().pattern(/^[A-Za-z_][A-Za-z0-9_]*$/), field => {
  const words = field.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().split('_')
  if (words.some(word => /^(?:key|token|secret|password|authorization|headers?|cookies?|credentials?|constructor|prototype|proto)$/.test(word))) {
    throw new Error('MCP summary fields cannot select authentication or credential parameters.')
  }
  return field
})

/** Defaults apply to every MCP without display-name overrides. */
export const McpProgressConfig: z<McpProgressConfig> = z.object({
  runningDelayMs: z.number().step(1).min(0).max(2147483647).default(1500),
  mergeWindowMs: z.number().step(1).min(0).max(2147483647).default(1000),
  tools: z.dict(z.object({ summaryFields: z.array(summaryField).default([]) })).default({}),
}).default({})

function publicText(text: string): string {
  const redacted = text.replace(/https?:\/\/[^\s]+/giu, value => {
    const url = URL.parse(value)
    return url === null ? '[链接]' : `${url.host}${url.pathname}`
  }).replace(/\b(?:Bearer|Basic)\s+\S+/giu, '[已隐藏]')
    .replace(/\b(?:api[_-]?key|access[_-]?token|password|secret|token)\s*[:=]\s*\S+/giu, '[已隐藏]')
  const characters = Array.from(redacted.replace(/\s+/gu, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim())
  return (characters.length > 120 ? `${characters.slice(0, 119).join('')}…` : characters.join('')).replace(/[\\`*_[\]<>#|~]/gu, '\\$&')
}

/**
 * Format an MCP identity without technical prefixes or arbitrary argument dumps.
 * @param name - Exact public tool name, including its server namespace.
 * @param args - Logged JSON arguments; only configured scalar fields can become summaries.
 * @param config - Explicit summary-field selections.
 * @returns Base and per-call labels; undefined denotes an ordinary Harness tool.
 */
export function mcpProgressLabel(name: string, args: string, config: McpProgressConfig): { base: string; label: string } | undefined {
  const identity = /^mcp__([A-Za-z0-9_-]+?)__(.+)$/u.exec(name)
  if (identity === null) return undefined
  const server = identity[1]!
  const tool = identity[2]!
  const presentation = Object.hasOwn(config.tools, name) ? config.tools[name] : undefined
  const base = publicText(`${server} · ${tool.replace(/[_-]+/gu, ' ')}`)
  let value: unknown
  try { value = JSON.parse(args) }
  catch (_error) { /* Execution reports invalid JSON; progress still shows the tool identity. */ }
  const details: string[] = []
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const field of presentation?.summaryFields ?? []) {
      if (!Object.hasOwn(value, field)) continue
      const item: unknown = Reflect.get(value, field)
      if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
        if (String(item).trim() !== '') details.push(String(item))
      }
    }
  }
  const summary = publicText(details.join('、'))
  return { base, label: summary === '' ? base : `${base}「${summary}」` }
}
