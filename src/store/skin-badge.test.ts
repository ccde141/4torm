import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SKIN, normalizeSkinConfig } from './skin-config';

test('the sidebar badge starts hidden and honors a saved opt-in', () => {
  assert.equal(DEFAULT_SKIN.badge?.enabled, false);
  assert.equal(normalizeSkinConfig({}).badge?.enabled, false);

  const badge = { enabled: true, text: 'Saved badge', subtitle: 'Saved subtitle' };
  assert.deepEqual(normalizeSkinConfig({ badge }).badge, badge);
});
