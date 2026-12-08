/** Isolated HTTP MCP fixture with a single observable lookup tool. */
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'

/**
 * Listen on an allocated loopback port and own a temporary model workspace.
 * @returns Endpoint, workspace, call counter and cleanup; callers close after disposing service contexts.
 */
export async function startMcpFixture() {
  const root = await mkdtemp(join(tmpdir(), 'route-mcp-'))
  let calls = 0
  const server = createServer((req, res) => {
    const handle = async (): Promise<void> => {
      if (req.method !== 'POST') { res.writeHead(405).end(); return }
      let body = ''
      for await (const chunk of req) body += String(chunk)
      const message = z.object({ id: z.union([z.string(), z.number()]).optional(), method: z.string(),
        params: z.object({ protocolVersion: z.string().optional() }).passthrough().optional(),
      }).parse(JSON.parse(body))
      if (message.id === undefined) { res.writeHead(202).end(); return }
      let result: object = {}
      if (message.method === 'initialize') result = { protocolVersion: message.params?.protocolVersion,
        capabilities: { tools: {} }, serverInfo: { name: 'route-fixture', version: '1' } }
      else if (message.method === 'tools/list') result = {
        tools: [{ name: 'lookup', description: 'Look up an item.', inputSchema: { type: 'object', properties: {} } }],
      }
      else if (message.method === 'tools/call') { calls++; result = { content: [{ type: 'text', text: 'MCP_OK' }] } }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
    }
    void handle().catch(() => { res.writeHead(500).end() })
  })
  const close = async (): Promise<void> => {
    server.closeAllConnections()
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await rm(root, { recursive: true, force: true })
  }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('No MCP fixture address')
    return { root, url: `http://127.0.0.1:${address.port}/mcp`, calls: () => calls, close }
  } catch (error) {
    await close()
    throw error
  }
}
