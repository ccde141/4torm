import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { writeMemory, updateMemory, deleteMemory, listMemory, readMemory } from './agent-memory.js';
import { createRecallCatalog } from './memory-recall/catalog.js';
import { agentMemoryDir } from '../../services/data-paths.js';

const agentId = 'agent';
const now = '2026-10-21T00:00:00.000Z';
const memory = (summary: string, detail = summary) => ({ summary, detail,
  category: 'fact' as const, source: 'test', now });

async function fixture(t: test.TestContext) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-memory-concurrency-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const write = (summary: string, detail?: string) => writeMemory(dataDir, agentId, memory(summary, detail));
  return { dataDir, write, directory: agentMemoryDir(dataDir, agentId) };
}

test('池化 Agent 同时写不同记忆不会丢失索引行', async t => {
  const f = await fixture(t);
  const writes = await Promise.all(Array.from({ length: 12 }, (_, n) => f.write(`fact ${n}`, `detail ${n}`)));
  const rows = await listMemory(f.dataDir, agentId);
  assert.equal(rows.length, writes.length);
  for (let n = 0; n < writes.length; n++) {
    assert.equal((await readMemory(f.dataDir, agentId, writes[n].slug))?.detail, `detail ${n}`);
  }
});

test('池化 Agent 同时写同摘要时为每条正文分配独立 slug', async t => {
  const f = await fixture(t);
  const writes = await Promise.all(Array.from({ length: 8 }, (_, n) => f.write('same title', `detail ${n}`)));
  assert.equal(new Set(writes.map(result => result.slug)).size, 8);
  assert.equal((await listMemory(f.dataDir, agentId)).length, 8);
  for (let n = 0; n < writes.length; n++) {
    assert.equal((await readMemory(f.dataDir, agentId, writes[n].slug))?.detail, `detail ${n}`);
  }
});

test('同一 Agent 的编辑、删除与新增共享完整的变更锁', async t => {
  const f = await fixture(t);
  const first = await f.write('first');
  const removed = await f.write('removed');
  await Promise.all([
    updateMemory(f.dataDir, agentId, first.slug, { detail: 'changed', now }),
    updateMemory(f.dataDir, agentId, first.slug, { category: 'feedback', now }),
    deleteMemory(f.dataDir, agentId, removed.slug),
    f.write('created'),
  ]);
  const rows = await listMemory(f.dataDir, agentId);
  assert.deepEqual(rows.map(row => row.slug).sort(), ['created', first.slug].sort());
  const entry = await readMemory(f.dataDir, agentId, first.slug);
  assert.equal(entry?.detail, 'changed');
  assert.equal(entry?.category, 'feedback');
  assert.equal(await readMemory(f.dataDir, agentId, removed.slug), null);
});

for (const indexContents of ['damaged index', '', '- entry | unknown | | summary']) {
  test(`损坏的记忆索引阻止所有变更并保留原文: ${JSON.stringify(indexContents)}`, async t => {
    const f = await fixture(t);
    const original = await f.write('original');
    const entryFile = path.join(f.directory, `${original.slug}.md`);
    const originalEntry = await fs.readFile(entryFile, 'utf8');
    const indexFile = path.join(f.directory, 'index.md');
    await fs.writeFile(indexFile, indexContents);
    await assert.rejects(listMemory(f.dataDir, agentId), /长期记忆数据损坏/);
    await assert.rejects(f.write('new'), /长期记忆数据损坏/);
    await assert.rejects(updateMemory(f.dataDir, agentId, original.slug, { detail: 'must not overwrite', now }),
      /长期记忆数据损坏/);
    await assert.rejects(deleteMemory(f.dataDir, agentId, original.slug), /长期记忆数据损坏/);
    assert.equal(await fs.readFile(indexFile, 'utf8'), indexContents);
    assert.equal(await fs.readFile(entryFile, 'utf8'), originalEntry);
  });
}

test('索引 IO 失败在修改主文件之前报告，失败队列不阻塞后续合法变更', async t => {
  const f = await fixture(t);
  const original = await f.write('original');
  const entryFile = path.join(f.directory, `${original.slug}.md`);
  const originalEntry = await fs.readFile(entryFile, 'utf8');
  const indexFile = path.join(f.directory, 'index.md');
  await fs.rename(indexFile, `${indexFile}.backup`);
  await fs.mkdir(indexFile);
  await assert.rejects(updateMemory(f.dataDir, agentId, original.slug, { detail: 'must not overwrite', now }));
  await assert.rejects(deleteMemory(f.dataDir, agentId, original.slug));
  await assert.rejects(f.write('new'));
  assert.equal(await fs.readFile(entryFile, 'utf8'), originalEntry);
  await fs.rmdir(indexFile);
  await fs.rename(`${indexFile}.backup`, indexFile);
  await f.write('next');
  assert.equal((await listMemory(f.dataDir, agentId)).length, 2);
});

test('索引缺失时不复用磁盘已有条目的 slug，也不能越界读取', async t => {
  const f = await fixture(t);
  const first = await f.write('same', 'first detail');
  await fs.rm(path.join(f.directory, 'index.md'));
  const second = await f.write('same', 'second detail');
  assert.notEqual(first.slug, second.slug);
  assert.equal((await readMemory(f.dataDir, agentId, first.slug))?.detail, 'first detail');
  assert.equal((await readMemory(f.dataDir, agentId, second.slug))?.detail, 'second detail');
  await assert.rejects(readMemory(f.dataDir, agentId, '../../outside'), /slug 无效/);
});

test('多行标签可以保存，随后读取正文与索引得到同一组标签', async t => {
  const f = await fixture(t);
  const { slug } = await writeMemory(f.dataDir, agentId, {
    ...memory('release check'), tags: ['release QA\nregression', 'build|test'],
  });
  const [row] = await listMemory(f.dataDir, agentId);
  assert.deepEqual(row.tags, ['release QA regression', 'build｜test']);
  assert.deepEqual((await readMemory(f.dataDir, agentId, slug))?.tags, row.tags);
});

test('索引替换失败时回退正文写入、编辑和删除，重试仍使用原标识与版本', async t => {
  const f = await fixture(t);
  const index = path.join(f.directory, 'index.md');
  const originalRename = fs.rename.bind(fs);
  let fail = true;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (to === index && fail) {
      fail = false;
      throw Object.assign(new Error('fixture: index replace failed'), { code: 'EIO' });
    }
    return originalRename(from, to);
  });

  await assert.rejects(f.write('release check'), /index replace failed/);
  assert.equal(await readMemory(f.dataDir, agentId, 'release-check'), null);
  const { slug } = await f.write('release check');
  assert.equal(slug, 'release-check');
  fail = true;
  await assert.rejects(updateMemory(f.dataDir, agentId, slug, { detail: 'updated', expectedUpdated: now, now }),
    /index replace failed/);
  assert.equal((await readMemory(f.dataDir, agentId, slug))?.updated, now);
  assert.equal((await readMemory(f.dataDir, agentId, slug))?.detail, 'release check');
  fail = true;
  await assert.rejects(deleteMemory(f.dataDir, agentId, slug, now), /index replace failed/);
  assert.equal((await readMemory(f.dataDir, agentId, slug))?.detail, 'release check');
  assert.deepEqual((await listMemory(f.dataDir, agentId)).map(row => row.slug), [slug]);
  await deleteMemory(f.dataDir, agentId, slug, now);
  assert.deepEqual(await listMemory(f.dataDir, agentId), []);
});

test('重启后首次读取会恢复尚未提交的记忆正文和索引', async t => {
  const f = await fixture(t);
  const { slug } = await f.write('original', 'previous detail');
  const entry = path.join(f.directory, `${slug}.md`);
  const index = path.join(f.directory, 'index.md');
  const journal = path.join(f.directory, '.memory-undo.json');
  const beforeEntry = await fs.readFile(entry, 'utf8');
  const beforeIndex = await fs.readFile(index, 'utf8');
  await fs.writeFile(journal, JSON.stringify({ version: 1, slug, entry: beforeEntry, index: beforeIndex }));
  await fs.writeFile(entry, beforeEntry.replace('previous detail', 'uncommitted detail'));
  await fs.writeFile(index, beforeIndex.replaceAll('original', 'uncommitted'));

  assert.equal((await readMemory(f.dataDir, agentId, slug))?.detail, 'previous detail');
  assert.equal(await fs.readFile(index, 'utf8'), beforeIndex);
  assert.equal(await fs.readFile(entry, 'utf8'), beforeEntry);
  await assert.rejects(fs.access(journal), { code: 'ENOENT' });
});

test('主动召回先恢复上次尚未提交的删除，再返回同版本正文', async t => {
  const f = await fixture(t);
  const { slug } = await f.write('release check', 'previous detail');
  const entry = path.join(f.directory, `${slug}.md`);
  const index = path.join(f.directory, 'index.md');
  await fs.writeFile(path.join(f.directory, '.memory-undo.json'), JSON.stringify({
    version: 1, slug, entry: await fs.readFile(entry, 'utf8'), index: await fs.readFile(index, 'utf8'),
  }));
  await fs.rm(entry);
  const record = await createRecallCatalog(f.dataDir).read(agentId, `memory:${slug}`);
  assert.equal(record?.content, 'previous detail');
  assert.ok(record?.revision);
});

test('损坏的记忆条目与不存在的条目明确区分，编辑不会覆盖损坏原文', async t => {
  const f = await fixture(t);
  const original = await f.write('original');
  const file = path.join(f.directory, `${original.slug}.md`);
  await fs.writeFile(file, 'broken entry');
  await assert.rejects(readMemory(f.dataDir, agentId, original.slug), /长期记忆数据损坏/);
  await assert.rejects(updateMemory(f.dataDir, agentId, original.slug, { detail: 'new', now }), /长期记忆数据损坏/);
  assert.equal(await fs.readFile(file, 'utf8'), 'broken entry');
  assert.equal(await readMemory(f.dataDir, agentId, 'missing'), null);
});

test('空库起始就保留 index 控制文件名，同名摘要和后缀碰撞不覆盖任何正文', async t => {
  const f = await fixture(t);
  const first = await f.write('index', 'first');
  const second = await f.write('index-2', 'second');
  const third = await f.write('index', 'third');
  assert.equal(first.slug, 'index-2');
  assert.equal(second.slug, 'index-2-2');
  assert.equal(third.slug, 'index-3');
  assert.equal((await listMemory(f.dataDir, agentId)).length, 3);
  assert.equal((await readMemory(f.dataDir, agentId, first.slug))?.detail, 'first');
  assert.equal((await readMemory(f.dataDir, agentId, second.slug))?.detail, 'second');
  assert.equal((await readMemory(f.dataDir, agentId, third.slug))?.detail, 'third');
  const index = await fs.readFile(path.join(f.directory, 'index.md'), 'utf8');
  for (const slug of ['index', 'INDEX']) {
    await assert.rejects(readMemory(f.dataDir, agentId, slug), /slug 无效/);
    await assert.rejects(updateMemory(f.dataDir, agentId, slug, { detail: 'bad', now }), /slug 无效/);
    await assert.rejects(deleteMemory(f.dataDir, agentId, slug), /slug 无效/);
  }
  assert.equal(await fs.readFile(path.join(f.directory, 'index.md'), 'utf8'), index);
});
