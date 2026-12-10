import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeSkinConfig } from './skin-config';

test('rail opacity loads legacy defaults and preserves bounded saved values', () => {
  assert.equal(normalizeSkinConfig({}).atmosphereLineOpacity, 1);
  for (const value of [0, .5, 1, 1.75, 2]) {
    const config = normalizeSkinConfig({ atmosphereLineOpacity: value });
    assert.equal(normalizeSkinConfig(JSON.parse(JSON.stringify(config))).atmosphereLineOpacity, value);
  }
  assert.equal(normalizeSkinConfig({ atmosphereLineOpacity: -1 }).atmosphereLineOpacity, 0);
  assert.equal(normalizeSkinConfig({ atmosphereLineOpacity: 8 }).atmosphereLineOpacity, 2);
  assert.equal(normalizeSkinConfig({ atmosphereLineOpacity: NaN }).atmosphereLineOpacity, 1);
});
