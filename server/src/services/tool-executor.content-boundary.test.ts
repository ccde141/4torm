import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { executeTool } from './tool-executor.js';

test('recursive content search validates every link target and terminates link cycles', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'search-content-boundary-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  const dataDir = path.join(project, 'data');
  const workspace = path.join(project, 'workspace');
  const outside = path.join(root, 'outside');
  const executors = path.join(dataDir, 'tools', 'executors');
  for (const directory of [executors, workspace, outside]) await fs.mkdir(directory, { recursive: true });
  for (const file of ['_resolve.js', 'search_content.js']) await fs.copyFile(
    new URL(`../../../data/tools/executors/${file}`, import.meta.url), path.join(executors, file));
  await fs.writeFile(path.join(workspace, 'local.txt'), 'MATCH local');
  await fs.writeFile(path.join(outside, 'secret.txt'), 'MATCH outside-fixture');
  await fs.symlink(outside, path.join(workspace, 'external'), 'junction');
  await fs.symlink(workspace, path.join(workspace, 'cycle'), 'junction');
  const args = { dirPath: '.', pattern: 'MATCH' };
  const limited = await executeTool(dataDir, 'search_content', args, '', workspace, 'project');
  assert.match(limited, /MATCH local/);
  assert.doesNotMatch(limited, /outside-fixture/);
  assert.equal(limited.split('\n').length, 1);
  const unrestricted = await executeTool(dataDir, 'search_content', args, '', workspace, 'unrestricted');
  assert.match(unrestricted, /outside-fixture/);
  assert.equal(unrestricted.split('\n').length, 2);
});

test('built-in file tools protect provider and MCP credentials in a custom data directory', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-credential-boundary-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'custom-data');
  const executors = path.join(dataDir, 'tools', 'executors');
  const mcp = path.join(dataDir, 'mcp');
  await Promise.all([fs.mkdir(executors, { recursive: true }), fs.mkdir(mcp, { recursive: true })]);
  for (const file of ['_resolve.js', '_diff.js', 'read_file.js', 'write_file.js', 'delete_file.js', 'search_content.js']) {
    await fs.copyFile(new URL(`../../../data/tools/executors/${file}`, import.meta.url), path.join(executors, file));
  }
  await fs.symlink(mcp, path.join(root, 'mcp-alias'), 'junction');
  const files = ['providers.json', 'providers.json.42.fixture.tmp', 'mcp/servers.json'];
  for (const file of files) await fs.writeFile(path.join(dataDir, file), 'FIXTURE_MARKER');
  await fs.writeFile(path.join(dataDir, 'ordinary.json'), 'FIXTURE_MARKER ordinary');

  for (const mode of ['project', 'unrestricted'] as const) {
    const execute = (tool: string, args: Record<string, string>) => executeTool(dataDir, tool, args, '', root, mode);
    for (const file of [...files.map(file => path.join(dataDir, file)), path.join(root, 'mcp-alias', 'servers.json')]) {
      await assert.rejects(execute('read_file', { filePath: file }), /受保护/);
      await assert.rejects(execute('write_file', { filePath: file, content: 'replacement' }), /受保护/);
    }
    await assert.rejects(execute('delete_file', { filePath: mcp, recursive: 'true' }), /受保护/);
    const matches = await execute('search_content', { dirPath: dataDir, pattern: 'FIXTURE_MARKER' });
    assert.match(matches, /ordinary\.json/);
    assert.equal(matches.split('\n').length, 1);
  }
  for (const file of files) assert.equal(await fs.readFile(path.join(dataDir, file), 'utf8'), 'FIXTURE_MARKER');
});
