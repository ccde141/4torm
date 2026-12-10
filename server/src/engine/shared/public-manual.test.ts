import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { readPublicManualSection, searchPublicManual } from './public-manual.js';

function manualFixture(t: TestContext, files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), '4torm-public-manual-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const docs = path.join(root, 'docs');
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(docs, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return docs;
}

test('真实手册的自然语言查询在前三条内定位到对应章节', () => {
  const queries = [
    ['信风中断后怎么继续', 'docs/modes/tradewind.md#看见执行与结果'],
    ['技能缺少自己的执行器会怎样', 'docs/extend/skills.md#工具查找与覆盖顺序'],
  ];
  for (const [query, source] of queries) {
    const response = searchPublicManual({ query, limit: 3 });
    assert.equal(response.ok, true);
    assert.ok(response.result.includes(source), response.result);
    assert.doesNotMatch(response.result, /docs\/en\//);
    assert.match(response.result, /manual/);
  }
  const english = searchPublicManual({ query: 'Tool Lookup and Override Order', limit: 1 });
  assert.ok(english.result.includes('docs/en/extend/skills.md#Tool Lookup and Override Order'), english.result);
  assert.doesNotMatch(english.result, /docs\/(?:guide|modes|extend|architecture)\//);
});

test('概述列出真实标题，精读按规范标题匹配并区分 fenced code 内的示例', t => {
  const docsRoot = manualFixture(t, {
    'en/guide/example.md': [
      '# An Example', 'Introduction marker.', '## First Steps', 'Actual instructions.',
      '````markdown', '### Not a section', '```', '### Still in the example', '````',
      '~~~text', '# A sample title', '~~~',
      '### Last Check', 'Last section body only.',
    ].join('\n\n'),
  });
  const doc = 'docs/en/guide/example.md';
  const overview = readPublicManualSection({ doc, lang: 'zh', docsRoot });
  assert.equal(overview.ok, true);
  for (const text of ['Introduction marker.', 'First Steps', 'Last Check']) assert.ok(overview.result.includes(text));
  assert.doesNotMatch(overview.result, /Not a section|Still in the example|A sample title|Actual instructions|Last section body only/);

  const section = readPublicManualSection({ doc: 'guide/example.md', lang: 'en', section: '  ##  FIRST   steps ', docsRoot });
  assert.equal(section.ok, true);
  assert.match(section.result, /docs\/en\/guide\/example\.md#First Steps/);
  assert.match(section.result, /Actual instructions\./);
  assert.match(section.result, /### Still in the example/);
  assert.doesNotMatch(section.result, /Last section body only/);
  const unknown = readPublicManualSection({ doc, section: 'First', docsRoot });
  assert.equal(unknown.ok, false);
  assert.match(unknown.result, /First Steps/);
  assert.match(unknown.result, /Last Check/);
});

test('检索摘要围绕正文命中，条数与精读正文均有上限', t => {
  const body = '甲'.repeat(900) + '窗前放着圆规和尺子' + '乙'.repeat(9300) + '最后一行';
  const docsRoot = manualFixture(t, {
    'guide/limits.md': ['# 测量手册', ...Array.from({ length: 8 }, (_, i) => '## 工序' + i + '\n' + body)].join('\n\n'),
  });
  for (const [limit, expectedCount] of [[undefined, 4], [99, 6]] as const) {
    const response = searchPublicManual({ query: '圆规', limit, docsRoot });
    assert.equal(response.ok, true);
    assert.equal(new Set(response.result.match(/docs\/guide\/limits\.md#工序\d/g)).size, expectedCount);
    assert.match(response.result, /窗前放着圆规和尺子/);
    assert.doesNotMatch(response.result, /甲{281}|乙{281}/);
  }
  for (const [maxChars, expectedCap] of [[undefined, 4000], [64, 64], [20000, 8000]] as const) {
    const response = readPublicManualSection({ doc: 'docs/guide/limits.md', section: '工序0', maxChars, docsRoot });
    assert.equal(response.ok, true);
    const bodyCharacters = [...response.result].filter(c => c === '甲' || c === '乙').length;
    assert.ok(bodyCharacters > 0 && bodyCharacters <= expectedCap);
    assert.match(response.result, /截断|截取|省略|truncat/i);
    assert.doesNotMatch(response.result, /最后一行/);
  }
});

test('白名单之外的文档与路径不进入检索、目录或读取结果', t => {
  const sentinel = 'UnpublishableFixtureBody';
  const privatePage = '# PrivateFixtureTitle\n\nUnpublishableFixture ' + sentinel;
  const docsRoot = manualFixture(t, {
    'guide/open.md': '# 手册页\n\n可以公开。',
    'modes/room.md': '# 会议手册\n\n公开会议。',
    'en/guide/open.md': '# Published Page\n\nVisible instructions.',
    'en/modes/room.md': '# Meeting Manual\n\nPublic meetings.',
    '_internal/model-reasoning-history.md': privatePage,
    'en/_internal/notes.md': privatePage,
    '.vitepress/hidden.md': privatePage,
    'public/hidden.md': privatePage,
    'guide/nested/hidden.md': privatePage,
    'guide/code.ts': privatePage,
    '../README.md': privatePage,
  });
  const hidden = ['_internal/model-reasoning-history.md', '.vitepress/hidden.md', 'public/hidden.md', 'guide/nested/hidden.md',
    'docs/en/_internal/notes.md', 'guide/code.ts', '../README.md', '../../package.json', 'guide/../guide/open.md',
    path.join(docsRoot, 'guide', 'open.md')];
  for (const doc of hidden) {
    const response = readPublicManualSection({ doc, docsRoot });
    assert.equal(response.ok, false, doc);
    assert.ok(!response.result.includes(sentinel), doc);
  }
  for (const lang of ['en', 'zh'] as const) {
    const noMatch = searchPublicManual({ query: 'UnpublishableFixture', lang, docsRoot });
    assert.match(noMatch.result, /guide\/open\.md/);
    assert.match(noMatch.result, /modes\/room\.md/);
    assert.ok(noMatch.result.includes(lang === 'en' ? 'Published Page' : '手册页'));
    assert.ok(noMatch.result.includes(lang === 'en' ? 'Meeting Manual' : '会议手册'));
    assert.doesNotMatch(noMatch.result, /model-reasoning-history|hidden\.md|README\.md|PrivateFixtureTitle|UnpublishableFixtureBody/);
  }
});

test('白名单目录的外部符号链接或目录联接也不能暴露文档', t => {
  const docsRoot = manualFixture(t, {
    'guide/open.md': '# 手册页\n\n公开。',
    '../outside/secret.md': '# Private title\n\n外部探针正文',
    '../outside/guide/root.md': '# Private root\n\n外部根目录正文',
  });
  symlinkSync(path.join(docsRoot, '..', 'outside'), path.join(docsRoot, 'modes'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(readPublicManualSection({ doc: 'modes/secret.md', docsRoot }).ok, false);
  const response = searchPublicManual({ query: '外部探针', docsRoot });
  assert.match(response.result, /guide\/open\.md/);
  assert.doesNotMatch(response.result, /secret\.md|Private title|外部探针正文/);
  const linkedRoot = path.join(docsRoot, 'modes') + path.sep;
  assert.equal(readPublicManualSection({ doc: 'guide/root.md', docsRoot: linkedRoot }).ok, false);
});

test('修改、新增及删除文件会刷新同一语言的手册目录与正文', t => {
  const doc = 'guide/change.md';
  const docsRoot = manualFixture(t, { [doc]: '# 页面\n\n第一版文字' });
  assert.match(readPublicManualSection({ doc, docsRoot }).result, /第一版文字/);
  const file = path.join(docsRoot, doc);
  writeFileSync(file, '# 页面\n\n第二版文字');
  const changed = new Date(Date.now() + 5000);
  utimesSync(file, changed, changed);
  const updated = readPublicManualSection({ doc, docsRoot });
  assert.match(updated.result, /第二版文字/);
  assert.doesNotMatch(updated.result, /第一版文字/);

  writeFileSync(path.join(docsRoot, 'guide/added.md'), '# 新文档\n\n新增文字。');
  rmSync(file);
  const list = searchPublicManual({ query: '无匹配词', docsRoot });
  assert.match(list.result, /guide\/added\.md/);
  assert.doesNotMatch(list.result, /guide\/change\.md/);
  assert.equal(readPublicManualSection({ doc, docsRoot }).ok, false);
});
