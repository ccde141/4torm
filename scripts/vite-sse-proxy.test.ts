import assert from 'node:assert/strict'
import { createServer as createHttpServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import test from 'node:test'
import { createServer, loadConfigFromFile } from 'vite'

test('development proxy forwards an interrupted SSE response and preserves normal EOF', async t => {
  const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, resolve('vite.config.ts'))
  const api = loaded?.config.server?.proxy?.['/api']
  assert.ok(api && typeof api === 'object')

  const firstFrame = ': connected\n\n'
  const doneFrame = 'data: {"type":"done"}\n\n'
  let running: ServerResponse | undefined
  const upstream = createHttpServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(firstFrame)
    if (req.url === '/api/interrupted') running = res
    else res.end(doneFrame)
  })
  await new Promise<void>(ready => upstream.listen(0, '127.0.0.1', ready))
  t.after(() => { upstream.closeAllConnections(); upstream.close() })

  const target = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
  const vite = await createServer({ configFile: false, logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0, watch: null, ws: false, hmr: false,
      proxy: { '/api': { ...api, target } } },
    optimizeDeps: { noDiscovery: true, include: [] },
  })
  t.after(() => vite.close())
  await vite.listen()
  const origin = `http://127.0.0.1:${(vite.httpServer?.address() as AddressInfo).port}`
  const signal = AbortSignal.timeout(3000)
  const response = await fetch(origin + '/api/interrupted', { signal })
  const reader = response.body!.getReader()
  assert.equal(new TextDecoder().decode((await reader.read()).value), firstFrame)
  assert.ok(running)
  running.destroy()
  // Fetch implementations report this as either a failed read or EOF without a done frame.
  const closed = await reader.read().then(result => result.done, () => true)
  assert.equal(closed, true)
  assert.equal(signal.aborted, false, 'the proxy must release the reader before its local deadline')

  const normal = await fetch(origin + '/api/normal', { signal: AbortSignal.timeout(3000) })
  assert.equal(await normal.text(), firstFrame + doneFrame)
})
