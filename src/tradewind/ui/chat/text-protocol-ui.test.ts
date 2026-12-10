import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('node and meeting chat render projected messages without interpreting legacy protocol tags', () => {
  for (const file of ['./AgentChatWindow.tsx', './AgentChatView.tsx', '../meeting/MeetingMessageItem.tsx']) {
    const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /<(?:action|answer|think|result)\b/i, file);
  }
});
