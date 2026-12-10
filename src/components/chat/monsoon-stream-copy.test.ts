import assert from 'node:assert/strict';
import test from 'node:test';
import { chatEn, chatZh } from '../../i18n/chat-messages';
import { monsoonStreamCopy } from './monsoon-stream-copy';

test('Monsoon wait copy switches to the longer cycle at five actual elapsed seconds', () => {
  assert.equal(monsoonStreamCopy('llm-waiting', 0), 'chat.stream.wait.fast1');
  assert.equal(monsoonStreamCopy('llm-waiting', 4), 'chat.stream.wait.fast3');
  assert.equal(monsoonStreamCopy('llm-waiting', 5), 'chat.stream.wait.slow1');
  assert.equal(monsoonStreamCopy('llm-waiting', 10), 'chat.stream.wait.slow1');
  assert.equal(monsoonStreamCopy('llm-waiting', 11), 'chat.stream.wait.slow2');
});

test('Monsoon reasoning and writing remain distinct while tool labels stay fixed and bilingual', () => {
  assert.equal(monsoonStreamCopy('reasoning', 0), 'chat.stream.reasoning.1');
  assert.equal(monsoonStreamCopy('model-output', 0), 'chat.stream.output.1');
  assert.equal(monsoonStreamCopy('model-output', 6), 'chat.stream.output.2');
  assert.equal(monsoonStreamCopy('tool-preparing', 0), monsoonStreamCopy('tool-preparing', 90));
  assert.equal(monsoonStreamCopy('tool-exec', 0), monsoonStreamCopy('tool-exec', 90));
});

test('Monsoon has 109 concise bilingual phrases across the four pools', () => {
  const keys = Object.keys(chatZh) as (keyof typeof chatZh)[];
  for (const [pool, count] of [['wait.fast', 32], ['wait.slow', 32], ['reasoning.', 32], ['output.', 13]] as const) {
    const poolKeys = keys.filter(key => key.startsWith(`chat.stream.${pool}`));
    assert.equal(poolKeys.length, count);
    for (const key of poolKeys) {
      assert.match(chatZh[key], /^\p{Script=Han}{5}…$/u, key);
      assert.match(chatEn[key], /^[\p{Script=Latin}’'-]+(?: [\p{Script=Latin}’'-]+){1,2}…$/u, key);
    }
  }
});

test('Monsoon selects a stable opening and rotates writing across beats within a turn', () => {
  assert.notEqual(monsoonStreamCopy('llm-waiting', 0, 'turn-a'), monsoonStreamCopy('llm-waiting', 0, 'turn-b'));
  assert.equal(monsoonStreamCopy('llm-waiting', 5, 'turn-a'), monsoonStreamCopy('llm-waiting', 7, 'turn-a'));
  assert.equal(monsoonStreamCopy('model-output', 0, 'turn-a'), monsoonStreamCopy('model-output', 5, 'turn-a'));
  assert.notEqual(monsoonStreamCopy('model-output', 5, 'turn-a'), monsoonStreamCopy('model-output', 6, 'turn-a'));
  assert.notEqual(monsoonStreamCopy('model-output', 0, 'turn-a'), monsoonStreamCopy('model-output', 0, 'turn-b'));
});
