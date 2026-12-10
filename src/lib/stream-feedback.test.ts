import assert from 'node:assert/strict';
import test from 'node:test';
import { formatStreamSeconds, getToolTarget, selectStreamMicrocopy } from './stream-feedback';

test('microcopy changes at the measured five-second boundary and then on five- to six-second beats', () => {
  const fast = ['first', 'second', 'third'];
  const slow = ['slow-a', 'slow-b', 'slow-c'];
  assert.deepEqual([undefined, 0, 2, 4, 4.99, 5, 10, 11, 16, 22].map(time => selectStreamMicrocopy(time, fast, slow)),
    ['first', 'first', 'second', 'third', 'third', 'slow-a', 'slow-a', 'slow-b', 'slow-c', 'slow-a']);
  assert.equal(selectStreamMicrocopy(6, fast), 'second');
  assert.equal(selectStreamMicrocopy(0, []), undefined);
});

test('a round seed varies the opening phrase and repeats the same choice within a time slot', () => {
  const fast = ['first', 'second', 'third'];
  const slow = ['slow-a', 'slow-b', 'slow-c'];
  const opening = (seed: string | number, elapsed: number) => selectStreamMicrocopy(elapsed, fast, slow, seed);
  assert.notEqual(opening('turn-a', 0), opening('turn-b', 0));
  assert.equal(opening('turn-a', 0.8), opening('turn-a', 0));
  assert.equal(opening('turn-a', 5), opening('turn-a', 10.4));
  assert.notEqual(opening('turn-a', 5), opening('turn-a', 10.5));
  assert.equal(opening(7, 3), opening('7', 3));
  assert.equal(selectStreamMicrocopy(0, [], slow, 'a'), 'slow-b');
  assert.equal(selectStreamMicrocopy(0, [], [], 'a'), undefined);
});

test('a seeded phase shuffles each pool and visits every phrase before repeating', () => {
  const pool = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const cycle = (seed: string, start = 0) => pool.map((_, beat) => selectStreamMicrocopy((start + beat) * 5.5, pool, [], seed));
  const seed = 'round-a:writing';
  const phrases = cycle(seed);
  const opening = pool.indexOf(phrases[0]!);
  assert.deepEqual([...phrases].sort(), pool);
  assert.notDeepEqual(phrases, [...pool.slice(opening), ...pool.slice(0, opening)]);
  assert.notDeepEqual(phrases, cycle('round-a:writing-after-tool'));
  assert.deepEqual(phrases, cycle(seed));
  const nextCycle = cycle(seed, pool.length);
  assert.deepEqual([...nextCycle].sort(), pool);
  assert.notDeepEqual(nextCycle, phrases);
  assert.notEqual(phrases.at(-1), nextCycle[0]);
});

test('timing and targets use real values including explicit file, command, and resource fields', () => {
  assert.equal(formatStreamSeconds(3.8), '3s');
  assert.equal(formatStreamSeconds(67), '1m 7s');
  assert.equal(getToolTarget({ path: ' /tmp/report.md ' }), '/tmp/report.md');
  assert.equal(getToolTarget({ command: 'git status' }), 'git status');
  assert.equal(getToolTarget({ filePath: '', input: { workflowId: 'workflow-a' } }), 'workflow-a');
  assert.equal(getToolTarget({ target: { id: 'unconfirmed' } }), undefined);
});
