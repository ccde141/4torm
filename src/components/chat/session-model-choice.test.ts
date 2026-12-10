import assert from 'node:assert/strict';
import test from 'node:test';
import { readSessionModel, writeSessionModel, forgetSessionModel } from './session-model-choice';

test('session choice takes precedence over run model; new sessions use the agent model', () => {
  const values = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } });
  try {
    assert.equal(readSessionModel('new', '', 'agent-model'), 'agent-model');
    assert.equal(readSessionModel('old', 'saved-model', 'agent-model'), 'saved-model');
    writeSessionModel('old', 'next-turn-model');
    assert.equal(readSessionModel('old', 'running-model', 'agent-model'), 'next-turn-model');
    assert.equal(readSessionModel('another-new', '', 'agent-model'), 'agent-model');
    values.set('4torm:session-model:reloaded', 'persisted-choice');
    assert.equal(readSessionModel('reloaded', 'saved-model', 'agent-model'), 'persisted-choice');
    forgetSessionModel('old');
    assert.equal(values.has('4torm:session-model:old'), false);
    assert.equal(readSessionModel('old', 'saved-model', 'agent-model'), 'saved-model');
  } finally {
    forgetSessionModel('old');
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
