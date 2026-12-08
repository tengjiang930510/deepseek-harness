/** Compact public tool progress derived from committed Session events. */
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { McpProgressConfig, mcpProgressLabel } from './mcp-progress.ts'

const descriptionSchema = z.object({ description: z.string().trim().min(1) })
const searchArgs = z.object({ queries: z.array(z.string()) })
const fetchArgs = z.object({ url: z.string() })
const searchMeta = z.object({ sources: z.array(z.unknown()), truncated: z.boolean().optional() })
const fetchMeta = z.object({ statusCode: z.number().int().min(100).max(599), truncated: z.boolean().optional() })

function formatDetail(text: string): string {
  const characters = Array.from(text.replace(/\s+/gu, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim())
  return (characters.length > 120 ? `${characters.slice(0, 119).join('')}…` : characters.join(''))
    .replace(/[\\`*_[\]<>#|~]/gu, '\\$&')
}

function labelOf(name: string, args: string): string {
  let value: unknown
  try { value = JSON.parse(args) }
  catch (_error) { /* Invalid tool JSON is reported by execution; progress uses the tool name. */ }
  if (name === 'web_search') {
    const parsed = searchArgs.safeParse(value)
    const queries = parsed.success ? parsed.data.queries.map(query => query.trim()).filter(Boolean) : []
    const detail = formatDetail(queries.slice(0, 3).join('、'))
    if (detail === '') return '网页搜索'
    const remaining = queries.length > 3 ? `（共 ${queries.length} 个关键词）` : ''
    return `网页搜索「${detail}」${remaining}`
  }
  if (name === 'web_fetch') {
    const parsed = fetchArgs.safeParse(value)
    const url = parsed.success ? URL.parse(parsed.data.url) : null
    if (url === null || (url.protocol !== 'https:' && url.protocol !== 'http:')) return '网页解析'
    return `网页解析「${formatDetail(`${url.host}${url.pathname}`)}」`
  }
  const parsed = descriptionSchema.safeParse(value)
  return (parsed.success ? parsed.data.description : name)
    .replace(/\s+/g, ' ').replace(/[\\`*_[\]<>#|~]/g, '\\$&')
}

function resultDetail(name: string, meta: unknown): string {
  if (name === 'web_search') {
    const parsed = searchMeta.safeParse(meta)
    if (parsed.success) return ` · ${parsed.data.sources.length} 条来源${parsed.data.truncated ? '' : ''}`
  }
  if (name === 'web_fetch') {
    const parsed = fetchMeta.safeParse(meta)
    if (parsed.success) return ` · HTTP ${parsed.data.statusCode}${parsed.data.truncated ? '' : ''}`
  }
  return ''
}

/** Request-owned notices and bounded MCP success groups; disposal clears timers and display buffers. */
export class ToolProgress implements Disposable {
  private readonly calls = new Map<ToolCallId, {
    name: string
    label: string
    startedAt: number
    mcp: boolean
    base: string
    running: boolean
    timer: ReturnType<typeof setTimeout> | undefined
  }>()

  private pending: { name: string; base: string; label: string; count: number; duration: number; timer: ReturnType<typeof setTimeout> } | undefined

  /**
   * @param delayMs - delay before an unfinished call receives a running notice.
   * @param publish - bounded public progress sink.
   * @param fail - request failure owner for asynchronous sink errors.
   * @param mcp - MCP presentation and bounded merging policy; omission selects generic defaults.
   */
  constructor(
    private readonly delayMs: number,
    private readonly publish: (text: string) => void,
    private readonly fail: (error: unknown) => void,
    private readonly mcp: McpProgressConfig = McpProgressConfig(),
  ) {}

  /**
   * Track a committed call under its ordinary-tool or MCP running-notice policy.
   * @param event - root Session tool invocation.
   */
  call(event: SessionEvent<'tool/call'>): void {
    const mcp = mcpProgressLabel(event.data.name, event.data.arguments, this.mcp)
    const label = mcp?.label ?? labelOf(event.data.name, event.data.arguments)
    if (this.pending !== undefined && this.pending.name !== event.data.name) this.flush()
    const state = { name: event.data.name, label, base: mcp?.base ?? label, mcp: mcp !== undefined,
      running: false, startedAt: event.time, timer: undefined as ReturnType<typeof setTimeout> | undefined }
    this.calls.set(event.data.callId, state)
    const notify = (): void => {
      this.flush()
      state.running = true
      this.publish(`- ⏳ 正在执行：${label}`)
    }
    const delay = state.mcp ? this.mcp.runningDelayMs : this.delayMs
    if (delay === 0) notify()
    else state.timer = setTimeout(() => {
      try { notify() }
      catch (error) { this.fail(error) }
    }, delay)
  }

  /**
   * Record a result; short MCP successes may be grouped, while failures and ordinary results publish immediately.
   * @param event - result paired with an observed root call.
   */
  result(event: SessionEvent<'tool/result'>): void {
    // Every root result follows its call within this request's Session.
    const call = this.calls.get(event.data.message.toolCallId) as NonNullable<ReturnType<typeof this.calls.get>>
    clearTimeout(call.timer)
    this.calls.delete(event.data.message.toolCallId)
    const duration = Math.max(0, event.time - call.startedAt)
    const seconds = (duration / 1000).toFixed(1)
    const failed = event.data.message.isError === true
    const code = event.data.error === undefined ? '' : `（${event.data.error.code}）`
    const detail = failed ? '' : resultDetail(call.name, event.data.meta)
    if (call.mcp && !failed && !call.running && this.mcp.mergeWindowMs > 0) {
      if (this.pending?.name === call.name) { this.pending.count++; this.pending.duration += duration }
      else {
        this.flush()
        const timer = setTimeout(() => {
          try { this.flush() }
          catch (error) { this.fail(error) }
        }, this.mcp.mergeWindowMs)
        this.pending = { name: call.name, base: call.base, label: call.label, count: 1, duration, timer }
      }
      return
    }
    this.flush()
    this.publish(`- ${failed ? '✗ 失败' : '✓ 完成'}：${call.label} · ${seconds} 秒${detail}${code}`)
  }

  /** Emit buffered MCP successes before other visible output; failures are never buffered. */
  flush(): void {
    const pending = this.pending
    if (pending === undefined) return
    this.pending = undefined
    clearTimeout(pending.timer)
    const seconds = (pending.duration / 1000).toFixed(1)
    this.publish(pending.count === 1
      ? `- ✓ 完成：${pending.label} · ${seconds} 秒`
      : `- ✓ 完成：${pending.base} · ${pending.count} 次 · 累计 ${seconds} 秒`)
  }

  /** Cancel unpublished notices and groups without writing during request teardown. */
  [Symbol.dispose](): void {
    for (const call of this.calls.values()) clearTimeout(call.timer)
    this.calls.clear()
    if (this.pending !== undefined) clearTimeout(this.pending.timer)
    this.pending = undefined
  }
}
