import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_TEXTURE, normalizeSkinConfig } from './skin-config';
import { loadSkinConfig, patchTexture, type SkinConfig } from './skin';

test('optional grid strength round-trips and clamps older or invalid settings safely', () => {
  const normalize = (gridOpacity?: number) => normalizeSkinConfig({ texture: {
    ...DEFAULT_TEXTURE, layers: ['grid'], ...(gridOpacity === undefined ? {} : { gridOpacity }),
  } }).texture;

  assert.ok(!Object.hasOwn(normalize()!, 'gridOpacity'));
  assert.ok(!Object.hasOwn(normalize(NaN)!, 'gridOpacity'));
  assert.equal(normalize(-0.5)?.gridOpacity, 0);
  assert.equal(normalize(1.5)?.gridOpacity, 1);
  assert.equal(normalizeSkinConfig(JSON.parse(JSON.stringify({ texture: normalize(0.63) }))).texture?.gridOpacity, 0.63);
});

test('grid strength draws independently from the wallpaper and persists through reload', async () => {
  const originalFetch = globalThis.fetch;
  const originalDocument = globalThis.document;
  const styles = new Map<string, string>();
  let stored: SkinConfig = { primaryColor: '#FFFFFF', texture: {
    ...DEFAULT_TEXTURE, layers: ['custom', 'grid'], opacity: 0.72, blur: 11, blend: 'multiply',
  } };
  try {
    globalThis.document = {
      documentElement: { style: { setProperty: (key: string, value: string) => styles.set(key, value) } },
    } as unknown as Document;
    globalThis.fetch = async (input, init) => {
      const route = new URL(String(input), 'http://localhost').pathname;
      if (route === '/api/storage/read') return Response.json(stored);
      if (route === '/api/storage/write') stored = JSON.parse(String(init?.body)) as SkinConfig;
      return Response.json({});
    };

    await loadSkinConfig();
    assert.equal(styles.get('--skin-grid-opacity'), '0.18');
    assert.equal(patchTexture({ gridOpacity: 2 }).texture?.gridOpacity, 1);
    assert.equal(patchTexture({ gridOpacity: Number.NaN }).texture?.gridOpacity, undefined);
    assert.equal(styles.get('--skin-grid-opacity'), '0.18');
    patchTexture({ gridOpacity: 0.63 });
    assert.equal(styles.get('--skin-grid-opacity'), '0.63');
    assert.equal(styles.get('--texture-opacity'), '0.72');
    assert.equal(styles.get('--texture-blur'), '11px');
    assert.equal(styles.get('--texture-blend'), 'multiply');

    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(stored.texture?.gridOpacity, 0.63);
    assert.equal((await loadSkinConfig()).texture?.gridOpacity, 0.63);
  } finally {
    await new Promise(resolve => setTimeout(resolve, 300));
    globalThis.fetch = originalFetch;
    globalThis.document = originalDocument;
  }
});
