import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileMonsoonSessionRepository, SessionRevisionConflictError } from './session-repository.js';
import { storedMonsoonContext } from '../application/active-context.js';
import { recallWorkInput } from '../application/recall-source.js';

function session(id = 'session-a') {
  return {
    id, agentId: 'agent-a', agentName: 'A', title: 'New', messages: [], model: 'model-a',
    systemPrompt: '', createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z', revision: 0,
  };
}

test('session repository rebuilds a legacy index without modifying the primary conversation', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-monsoon-session-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const repository = new FileMonsoonSessionRepository(dataDir);

  const created = await repository.create(session());
  assert.equal(created.revision, 1);
  assert.equal(created.messageRevision, 1);
  await fs.writeFile(path.join(dataDir, 'agents', 'agent-a', 'sessions', '_index.json'),
    JSON.stringify(['session-a']), 'utf8');
  const primary = path.join(dataDir, 'agents', 'agent-a', 'sessions', 'session-a.json');
  const original = await fs.readFile(primary, 'utf8');

  const listed = await repository.list('agent-a');
  assert.equal(listed[0]?.id, 'session-a');
  assert.equal(listed[0]?.revision, 1);
  const rebuilt = JSON.parse(await fs.readFile(
    path.join(dataDir, 'agents', 'agent-a', 'sessions', '_index.json'), 'utf8'));
  assert.equal(rebuilt[0].d.id, 'session-a');
  assert.equal(typeof rebuilt[0].f, 'string');
  assert.equal(await fs.readFile(primary, 'utf8'), original);
});

test('listing an absent Agent never recreates its deleted directory', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-monsoon-session-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const repository = new FileMonsoonSessionRepository(dataDir);
  const agentDir = path.join(dataDir, 'agents', 'agent-deleted');
  assert.deepEqual(await repository.list('agent-deleted'), []);
  await assert.rejects(fs.access(agentDir), { code: 'ENOENT' });
});

test('session replacement is compare-and-swap and preserves manual title for content writes', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-monsoon-session-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const repository = new FileMonsoonSessionRepository(dataDir);
  const created = await repository.create(session());
  const renamed = await repository.replace({ ...created, title: 'Manual', titleManual: true }, 1, 'rename');
  assert.equal((await repository.titles('agent-a')).get('session-a'), 'Manual');
  assert.equal((await repository.titles('agent-other')).size, 0);
  assert.equal(renamed.messageRevision, 1);
  const saved = await repository.replace({ ...created, messages: [{
    id: 'message-a', role: 'user', content: 'hello', timestamp: '2026-01-01T00:00:01.000Z',
  }] }, 2, 'content');

  assert.equal(saved.title, 'Manual');
  assert.equal(saved.revision, 3);
  assert.equal(saved.messageRevision, 2);
  await assert.rejects(
    repository.replace({ ...saved, title: 'stale' }, 1, 'rename'),
    SessionRevisionConflictError,
  );
});

test('editing a compact marker changes the same summary in display, model context and recall', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-monsoon-summary-edit-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const repository = new FileMonsoonSessionRepository(dataDir);
  for (const [index, prefix] of ['', '[历史压缩记录]\n'].entries()) {
    const source = session(`summary-${index}`);
    const retained = { role: 'assistant', content: 'Retained recent reply' };
    const marker = { id: 'compact', role: 'system', type: 'compact-marker', contextExact: true,
      content: 'Old summary', timestamp: source.updatedAt, historyRevision: 0,
      nativeContext: [{ role: 'system', content: `${prefix}Old summary` }, retained] };
    const created = await repository.create({ ...source, messages: [marker] });
    const saved = await repository.replace({ ...created, messages: [{ ...marker, content: 'New summary',
      nativeContext: [marker.nativeContext[0], { ...retained, content: 'Eager browser edit' }] }] },
    created.revision, 'content');

    assert.equal(saved.messages[0].historyRevision, 1);
    assert.equal(saved.historyRevision, 1);
    assert.equal(saved.messages[0].content, 'New summary');
    assert.equal(recallWorkInput(saved, 0).summary, 'New summary');
    assert.deepEqual(storedMonsoonContext(saved), [{ role: 'system', content: `${prefix}New summary` }, retained]);
  }
});

test('an exact marker without an identifiable summary rejects the edit before storing it', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-monsoon-summary-invalid-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const repository = new FileMonsoonSessionRepository(dataDir);
  const source = session();
  const marker = { id: 'compact', role: 'system', type: 'compact-marker', contextExact: true,
    content: 'Old summary', timestamp: source.updatedAt, historyRevision: 0,
    nativeContext: [{ role: 'user', content: 'Retained user wording' }] };
  const created = await repository.create({ ...source, messages: [marker] });

  await assert.rejects(repository.replace({ ...created, messages: [{ ...marker, content: 'Changed' }] },
    created.revision, 'content'), /历史摘要缺少可更新的上下文记录/);
  assert.deepEqual(await repository.get(created.agentId, created.id), JSON.parse(JSON.stringify(created)));
});

test('editing summary text cannot restore a marker with changed or deleted source', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-monsoon-summary-source-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const repository = new FileMonsoonSessionRepository(dataDir);
  for (const remove of [false, true]) {
    const source = session(remove ? 'summary-deleted' : 'summary-edited');
    const user = { id: 'source', role: 'user', content: 'Old user wording', timestamp: source.updatedAt };
    const marker = { id: 'compact', role: 'system', type: 'compact-marker', contextExact: true,
      content: 'Old summary', timestamp: source.updatedAt, historyRevision: 0,
      nativeContext: [{ role: 'system', content: '[历史压缩记录]\nOld summary' },
        { role: 'user', content: user.content }] };
    const created = await repository.create({ ...source, messages: [user, marker] });
    const revised = await repository.replace({ ...created,
      ...(remove ? { deletedMessageIds: [user.id] } : {}), messages: [
        ...(remove ? [] : [{ ...user, content: 'Edited user wording' }]), { ...marker, content: 'Edited summary' },
      ] }, created.revision, 'content');
    assert.equal(revised.historyRevision, 1);
    assert.equal(revised.messages.at(-1)?.historyRevision, 0);
    assert.equal(revised.messages.at(-1)?.content, 'Edited summary');
    assert.deepEqual(storedMonsoonContext(revised).map(message => message.content),
      remove ? [] : ['Edited user wording']);

    const later = await repository.replace({ ...revised, messages: revised.messages.map(message =>
      message.id === marker.id ? { ...message, content: 'Edited one more time' } : message) }, revised.revision, 'content');
    assert.equal(later.historyRevision, 2);
    assert.equal(later.messages.at(-1)?.historyRevision, 0);
    assert.deepEqual(storedMonsoonContext(later), storedMonsoonContext(revised));
  }
});

test('model usage survives stale browser content saves without advancing message revision', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-monsoon-session-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const repository = new FileMonsoonSessionRepository(dataDir);
  const created = await repository.create({ ...session(), tokenUsage: {
    promptTokens: 5, completionTokens: 1, totalTokens: 6,
  } });
  await repository.updateTokenUsage('agent-a', 'session-a', {
    promptTokens: 20, completionTokens: 3, totalTokens: 23,
  });
  const current = await repository.get('agent-a', 'session-a');
  assert.equal(current?.revision, created.revision);
  assert.equal(current?.messageRevision, created.messageRevision);
  assert.equal((await repository.list('agent-a'))[0]?.tokenUsage?.totalTokens, 23);

  const saved = await repository.replace({ ...created, messages: [{
    id: 'user-a', role: 'user', content: 'hello', timestamp: '2026-01-01T00:00:01.000Z',
  }] }, created.revision, 'content');
  assert.equal(saved.tokenUsage?.totalTokens, 23);
  await repository.updateTokenUsage('agent-a', 'session-a', null);
  assert.equal((await repository.get('agent-a', 'session-a'))?.tokenUsage, undefined);
  assert.equal((await repository.list('agent-a'))[0]?.tokenUsage, undefined);
});

test('an old browser without usage cannot erase the first server measurement', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-monsoon-session-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const repository = new FileMonsoonSessionRepository(dataDir);
  const created = await repository.create(session());
  await repository.updateTokenUsage('agent-a', 'session-a', {
    promptTokens: 20, completionTokens: 3, totalTokens: 23,
  });

  const saved = await repository.replace({ ...created, messages: [{
    id: 'user-a', role: 'user', content: 'hello', timestamp: '2026-01-01T00:00:01.000Z',
  }] }, created.revision, 'content');
  assert.equal(saved.tokenUsage?.totalTokens, 23);

  const compacted = await repository.replace({ ...saved, tokenUsage: undefined },
    saved.revision, 'content', { clearTokenUsage: true });
  assert.equal(compacted.tokenUsage, undefined);
});

test('two repository instances cannot both replace the same session revision', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-monsoon-session-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const first = new FileMonsoonSessionRepository(dataDir);
  const second = new FileMonsoonSessionRepository(dataDir);
  const created = await first.create(session());
  const results = await Promise.allSettled([
    first.replace({ ...created, title: 'first' }, 1, 'rename'),
    second.replace({ ...created, title: 'second' }, 1, 'rename'),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected'
    && result.reason instanceof SessionRevisionConflictError).length, 1);
  assert.equal((await first.get('agent-a', 'session-a'))?.revision, 2);
});

test('session deletion removes one session and all owned sidecars without touching siblings', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-monsoon-session-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const repository = new FileMonsoonSessionRepository(dataDir);
  await repository.create(session());
  await repository.create(session('session-b'));
  const dir = path.join(dataDir, 'agents', 'agent-a', 'sessions');
  await fs.writeFile(path.join(dir, 'session-a.taskboard.json'), '{}');
  await fs.mkdir(path.join(dir, 'session-a.attachments'));
  await fs.mkdir(path.join(dir, 'session-a.compactions'));
  await fs.writeFile(path.join(dir, 'session-a.compactions', 'record.json'), '{}');
  await fs.mkdir(path.join(dir, 'session-a.inputs'));
  await fs.mkdir(path.join(dir, 'session-a.team'));
  await fs.mkdir(path.join(dir, 'session-a.runs'));

  const remove = fs.rm.bind(fs);
  const busy = t.mock.method(fs, 'rm', async (...args: Parameters<typeof fs.rm>) => {
    if (String(args[0]) === path.join(dir, 'session-a.team')) throw new Error('fixture: team directory busy');
    return remove(...args);
  });
  await assert.rejects(repository.delete('agent-a', 'session-a'), /team directory busy/);
  assert.ok(await repository.get('agent-a', 'session-a'));
  busy.mock.restore();
  assert.equal(await repository.delete('agent-a', 'session-a'), true);
  assert.equal(await repository.get('agent-a', 'session-a'), null);
  assert.ok(await repository.get('agent-a', 'session-b'));
  for (const suffix of ['.taskboard.json', '.attachments', '.inputs', '.team', '.runs', '.compactions']) {
    await assert.rejects(fs.access(path.join(dir, `session-a${suffix}`)));
  }
});

test('context replacement honours cancellation before primary rename and accepts a committed late abort', async t => {
  for (const stage of ['temporary', 'committed'] as const) await t.test(stage, async child => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-monsoon-cancel-'));
    child.after(() => fs.rm(dataDir, { recursive: true, force: true }));
    const repository = new FileMonsoonSessionRepository(dataDir);
    const created = await repository.create({ ...session(), messages: [{ id: 'original', role: 'user',
      content: '原始内容', timestamp: '2026-01-01T00:00:01.000Z' }] });
    const controller = new AbortController();
    if (stage === 'temporary') {
      const write = fs.writeFile.bind(fs);
      child.mock.method(fs, 'writeFile', async (...args: Parameters<typeof fs.writeFile>) => {
        const result = await write(...args);
        if (String(args[0]).includes('session-a.json.') && String(args[0]).endsWith('.tmp')) controller.abort();
        return result;
      });
    } else {
      const renameFile = fs.rename.bind(fs);
      child.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
        const result = await renameFile(...args);
        if (String(args[1]).endsWith('session-a.json')) controller.abort();
        return result;
      });
    }
    const replacement = repository.replace({ ...created, messages: [...created.messages, {
      id: 'compact', role: 'system', content: '完整摘要', timestamp: '2026-01-01T00:00:02.000Z',
      type: 'compact-marker', contextExact: true, nativeContext: [{ role: 'system', content: '完整摘要' }],
    }] }, created.revision, 'content', { clearTokenUsage: true, signal: controller.signal });
    if (stage === 'temporary') {
      await assert.rejects(replacement, { name: 'AbortError' });
      assert.deepEqual(await repository.get('agent-a', 'session-a'), created);
      assert.equal((await repository.list('agent-a'))[0].revision, created.revision);
    } else {
      const saved = await replacement;
      assert.equal(saved.messages.at(-1)?.content, '完整摘要');
      assert.equal(controller.signal.aborted, true);
      assert.deepEqual(await repository.get('agent-a', 'session-a'), JSON.parse(JSON.stringify(saved)));
    }
  });
});
