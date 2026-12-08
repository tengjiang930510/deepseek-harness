/** Generic names, explicit summaries and credential redaction. */
import { expect, it } from 'vitest'
import { McpProgressConfig, mcpProgressLabel } from '../src/mcp-progress.ts'

it('formats arbitrary MCP identities without a server-specific code path', () => {
  const config = McpProgressConfig()
  expect(mcpProgressLabel('mcp__Files__list_documents', '{}', config)).toEqual({ base: 'Files · list documents', label: 'Files · list documents' })
  expect(mcpProgressLabel('mcp__Calendar__find_events', '{}', config)?.base).toBe('Calendar · find events')
  expect(mcpProgressLabel('web_search', '{}', config)).toBeUndefined()
  expect(mcpProgressLabel('mcp__constructor__find', '{}', config)?.base).toBe('constructor · find')
})

it('shows only selected scalar fields, strips URL credentials, and escapes markdown', () => {
  const config = McpProgressConfig({ ...McpProgressConfig(),  tools: { mcp__Files__find: { summaryFields: ['query', 'url', 'nested'] } } })
  const label = mcpProgressLabel('mcp__Files__find', JSON.stringify({
    query: '[报告]', url: 'https://user:password@example.test/file?token=secret#private', nested: { private: 'hidden' },
    description: 'private description', token: 'private token',
  }), config)?.label ?? ''
  expect(label).toContain(String.raw`\[报告\]`)
  expect(label).toContain('example.test/file')
  for (const privateValue of ['password', 'secret', 'hidden', 'description', 'private token']) expect(label).not.toContain(privateValue)
})

it.each(['apiKey', 'access_token', 'headers', 'password', 'credential', '__proto__', 'constructor'])(
  'rejects sensitive or inherited summary field %s', field => {
    expect(() => McpProgressConfig({ ...McpProgressConfig(),  tools: { mcp__Files__find: { summaryFields: [field] } } })).toThrow()
  },
)

it('bounds long summaries, tolerates invalid tool JSON, and leaves unselected fields undisclosed', () => {
  const config = McpProgressConfig({ ...McpProgressConfig(),  tools: { mcp__Files__find: { summaryFields: ['query'] } } })
  const label = mcpProgressLabel('mcp__Files__find', JSON.stringify({ query: '文'.repeat(500), content: 'private' }), config)?.label ?? ''
  expect(label.length).toBeLessThan(180)
  expect(label).not.toContain('private')
  expect(mcpProgressLabel('mcp__Files__find', 'not JSON', config)?.label).toBe('Files · find')
})
