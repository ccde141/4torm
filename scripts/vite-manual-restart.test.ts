import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { createServer, loadConfigFromFile } from 'vite'

test('frontend file changes do not trigger updates or a restart', async () => {
  const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, resolve('vite.config.ts'))
  assert.ok(loaded)
  assert.equal(loaded.config.server?.watch, null)
  assert.equal(loaded.config.server?.hmr, false)
  assert.equal(loaded.config.server?.ws, false)
  const root = await mkdtemp(join(tmpdir(), '4torm-manual-vite-'))
  const server = await createServer({
    configFile: false, root, logLevel: 'silent',
    server: { watch: loaded.config.server.watch, hmr: false, ws: false, middlewareMode: true },
    optimizeDeps: { noDiscovery: true, include: [] },
  })
  const events: string[] = []
  let restarts = 0
  server.watcher.on('all', (event, file) => events.push(`${event}:${file}`))
  server.restart = async () => { restarts++ }
  try {
    await writeFile(join(root, 'index.html'), '<div>initial</div>')
    await server.transformIndexHtml('/', '<div>initial</div>')
    for (const directory of ['src', 'public', 'explainer-projects/skills']) {
      await mkdir(join(root, directory), { recursive: true })
      await writeFile(join(root, directory, 'index.html'), '<div>changed</div>')
      await writeFile(join(root, directory, 'tsconfig.json'), '{}')
    }
    await writeFile(join(root, 'index.html'), '<div>updated</div>')
    await writeFile(join(root, 'vite.config.ts'), 'export default {}')
    await writeFile(join(root, 'tsconfig.json'), '{}')
    await delay(600)
    assert.deepEqual(events, [])
    assert.equal(restarts, 0)
    assert.deepEqual(server.watcher.getWatched(), {})
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
})
