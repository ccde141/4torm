import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StreamCaret, StreamGlyph, toolGlyphKind, type ToolGlyphKind } from './StreamGlyph';

test('tools select intuitive strokes across the five visual categories', () => {
  const examples: Record<ToolGlyphKind, string[]> = {
    read: ['read_file', 'grep_text', 'list_directory', 'find_agent', 'inspect_workflow', 'web_search'],
    write: ['edit_file', 'write_file', 'create_task', 'update_topic', 'save_image', 'delete_model', 'register_tool'],
    run: ['bash', 'exec_command', 'run_script', 'start_workflow', 'start_discussion'],
    memory: ['recall_search', 'memory_read', 'use_skill'],
    collaborate: ['team_dispatch', 'start_delegation', 'contact', 'ask', 'delegate'],
    generic: ['request_status', ''],
  };
  for (const [family, tools] of Object.entries(examples)) for (const tool of tools) {
    assert.equal(toolGlyphKind(tool), family, tool);
  }
});

test('marks use currentColor and allow a static reasoning silhouette and departing caret', () => {
  const reasoning = renderToStaticMarkup(createElement(StreamGlyph, { kind: 'reasoning', active: false }));
  assert.match(reasoning, /width="16".*height="16"/);
  assert.match(reasoning, /fill="none".*stroke="currentColor"/);
  assert.match(reasoning, /aria-hidden="true"/);
  assert.match(reasoning, /class="stream-glyph__outline"/);
  assert.doesNotMatch(reasoning, /data-active/);
  assert.match(renderToStaticMarkup(createElement(StreamCaret)), /data-active="true"/);
  assert.match(renderToStaticMarkup(createElement(StreamCaret)), /class="stream-glyph__outline"/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(StreamCaret, { active: false })), /data-active/);
});
