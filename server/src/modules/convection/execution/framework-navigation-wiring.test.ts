import assert from 'node:assert/strict';
import test from 'node:test';
import { buildConvectionToolSections } from './handlers.js';

test('对流仅在文本通道提供工具目录，两个模式均省略框架导航', () => {
  const tools = [{ name: 'read_file', description: '读取文件' }];
  for (const native of [false, true]) {
    const prompt = buildConvectionToolSections(tools, native).join('\n\n');
    assert.doesNotMatch(prompt, /4torm 框架导航|能力扩展|docs\//);
    assert.equal(prompt.includes('### read_file'), !native);
    assert.equal(prompt.includes('JSON 调用信封'), !native);
  }
});

test('对流零工具角色不获得框架导航', () => {
  assert.deepEqual(buildConvectionToolSections([], true), []);
});
