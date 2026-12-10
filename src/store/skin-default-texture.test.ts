import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { DEFAULT_TEXTURE } from './skin-config.js';
import { clearCustomTexture, getSkinConfig, loadSkinConfig, patchTexture, uploadCustomTexture } from './skin.js';

test('default skin texture resolves to a bundled PNG', async () => {
  const asset = DEFAULT_TEXTURE.customPath;
  assert.ok(asset);
  assert.ok(DEFAULT_TEXTURE.layers.includes('custom'));
  const url = new URL(DEFAULT_TEXTURE.customImage!, 'http://localhost');
  assert.equal(url.pathname, '/api/storage/file');
  assert.equal(url.searchParams.get('path'), asset);
  const bytes = await readFile(new URL(`../../data/${asset}`, import.meta.url));
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
});

test('replacing or clearing the default texture preserves the bundled PNG', async () => {
  const originalFetch = globalThis.fetch;
  const originalDocument = globalThis.document;
  const originalFileReader = globalThis.FileReader;
  const deleted: string[] = [];
  class FakeReader {
    result: string | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL(): void {
      this.result = 'data:image/png;base64,YQ==';
      queueMicrotask(() => this.onload?.());
    }
  }
  try {
    globalThis.document = { documentElement: { style: { setProperty() {} } } } as unknown as Document;
    globalThis.FileReader = FakeReader as unknown as typeof FileReader;
    globalThis.fetch = async input => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/storage/read') return new Response('null');
      if (url.pathname === '/api/storage/delete') deleted.push(url.searchParams.get('path') ?? '');
      return new Response('{}');
    };
    await loadSkinConfig();
    await clearCustomTexture();
    await loadSkinConfig();
    await uploadCustomTexture(new File(['x'], 'replacement.png', { type: 'image/png' }));
    assert.ok(!deleted.includes(DEFAULT_TEXTURE.customPath!));
    await new Promise(resolve => setTimeout(resolve, 300));
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.document = originalDocument;
    globalThis.FileReader = originalFileReader;
  }
});

test('clearing an uploaded image keeps the file until the config write succeeds', async t => {
  const previousDocument = globalThis.document;
  globalThis.document = { documentElement: { style: { setProperty() {} } } } as unknown as Document;
  t.after(() => { globalThis.document = previousDocument; });
  const path = 'skin-textures/custom-123.png';
  const fixture = { texture: { ...DEFAULT_TEXTURE, customPath: path, customImage: '/fixture.png' } };
  const calls: string[] = [];
  let fail = true;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname === '/api/storage/read') return Response.json(fixture);
    if (init?.method === 'DELETE') { calls.push('delete'); return Response.json({}); }
    calls.push('persist');
    assert.equal(JSON.parse(String(init?.body)).texture.customPath, undefined);
    return fail ? new Response(null, { status: 500 }) : Response.json({});
  });
  await loadSkinConfig();
  await assert.rejects(async () => clearCustomTexture());
  assert.deepEqual(calls, ['persist']);
  assert.equal(getSkinConfig().texture?.customPath, path);
  fail = false;
  const cleared = await clearCustomTexture();
  assert.equal(cleared.texture?.customImage, undefined);
  assert.ok(cleared.texture?.layers.includes('custom'));
  assert.deepEqual(calls, ['persist', 'persist', 'delete']);

  fixture.texture.customPath = 'skin-config.json';
  await loadSkinConfig();
  await clearCustomTexture();
  assert.deepEqual(calls, ['persist', 'persist', 'delete', 'persist']);
});

test('an image upload keeps the saved video and respects a background switch made during upload', async () => {
  const originalFetch = globalThis.fetch;
  const originalDocument = globalThis.document;
  const originalFileReader = globalThis.FileReader;
  const styles = new Map<string, string>();
  const fixture = { texture: {
    ...DEFAULT_TEXTURE, layers: ['custom', 'grid'], video: { id: 'saved-video', fit: 'contain', opacity: 0.65 },
  } };
  let finishUpload: ((value: Response) => void) | undefined;
  let startUpload: (() => void) | undefined;
  const started = new Promise<void>(resolve => { startUpload = resolve; });
  try {
    globalThis.document = { documentElement: { style: { setProperty: (key: string, value: string) => styles.set(key, value) } } } as unknown as Document;
    globalThis.FileReader = class {
      result = 'data:image/png;base64,YQ==';
      onload?: () => void;
      readAsDataURL() { queueMicrotask(() => this.onload?.()); }
    } as unknown as typeof FileReader;
    globalThis.fetch = async input => {
      const route = new URL(String(input), 'http://localhost').pathname;
      if (route === '/api/storage/read') return Response.json(fixture);
      if (route === '/api/storage/upload') return new Promise(resolve => { finishUpload = resolve; startUpload?.(); });
      return Response.json({});
    };
    await loadSkinConfig();
    const uploading = uploadCustomTexture(new File(['x'], 'replacement.png', { type: 'image/png' }));
    await started;
    patchTexture({ layers: ['grid', 'video'] });
    finishUpload?.(Response.json({}));
    const { texture } = await uploading;

    assert.deepEqual(texture?.video, fixture.texture.video);
    assert.deepEqual(texture?.layers, ['grid', 'video']);
    assert.notEqual(texture?.customPath, DEFAULT_TEXTURE.customPath);
    assert.equal(styles.get('--texture'), 'none');
    assert.match(styles.get('--skin-grid') ?? '', /data:image\/svg\+xml/);
  } finally {
    await new Promise(resolve => setTimeout(resolve, 300));
    globalThis.fetch = originalFetch;
    globalThis.document = originalDocument;
    globalThis.FileReader = originalFileReader;
  }
});
