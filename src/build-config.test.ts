import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { build } from 'vite';

const chatStore = fs.readFileSync('src/store/chat.ts', 'utf8');

test('session aggregation does not use an ineffective dynamic agent import', () => {
  assert.doesNotMatch(chatStore, /await import\('\.\/agent'\)/);
  assert.match(chatStore, /import \{ getAgents \} from '\.\/agent';/);
});

test('production keeps first-paint libraries stable and loads other workspaces on demand', async () => {
  const result = await build({ logLevel: 'silent', build: { write: false } });
  assert.ok('output' in result);
  const html = result.output.find(part => part.type === 'asset' && part.fileName === 'index.html');
  assert.ok(html?.type === 'asset' && typeof html.source === 'string');
  const firstPaint = new Set([...html.source.matchAll(/\b(?:src|href)="\/([^" ]+\.js)"/g)].map(match => match[1]));
  for (const stable of ['react-vendor', 'content-vendor', 'conversation-feature']) {
    assert.ok([...firstPaint].some(file => file.startsWith(`assets/${stable}-`)), stable);
  }
  assert.ok(![...firstPaint].some(file => file.startsWith('assets/flow-vendor-')));
  for (const source of ['ConvectionPage', 'CyclonePage', 'TradeWindPage', 'TidePage', 'ToolsPage', 'SkillsPage', 'McpPage', 'SettingsPage']) {
    const entry = result.output.find(part => part.type === 'chunk' && part.isDynamicEntry
      && part.facadeModuleId?.endsWith(`/${source}.tsx`));
    assert.ok(entry, source);
    assert.ok(!firstPaint.has(entry.fileName), source);
  }
});
