import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const panel = fs.readFileSync('src/tradewind/ui/meeting/MeetingPanel.tsx', 'utf8');
const view = fs.readFileSync('src/tradewind/ui/meeting/MeetingPanelView.tsx', 'utf8');
const surface = `${panel}\n${view}`;
const styles = fs.readFileSync('src/tradewind/ui/meeting/meeting-panel-glass.css', 'utf8');
const sharedStyles = fs.readFileSync('src/styles/components/tradewind-panels.css', 'utf8');

test('会议浮窗固定从公共会议进入并提供双会话侧栏', () => {
  assert.match(panel, /useState<MeetingView>\('public'\)/);
  assert.match(surface, /tw-meeting-panel__rail/);
  assert.match(view, /tradewind\.meeting\.publicTitle/);
  assert.match(view, /tradewind\.meeting\.chairTitle/);
});

test('公共会议与会议助理私聊切换时保持挂载', () => {
  assert.match(view, /tw-meeting-panel__conversation--public/);
  assert.match(view, /tw-meeting-panel__conversation--chair/);
  assert.doesNotMatch(view, /activeView === 'public'\s*&&/);
  assert.doesNotMatch(view, /activeView === 'chair'\s*&&/);
});

test('会议浮窗使用信风本地玻璃面与消息边缘', () => {
  assert.match(view, /tw-meeting-overlay--glass/);
  assert.match(view, /className="tw-meeting-backdrop" aria-hidden="true"/);
  assert.match(styles, /\.tw-meeting-backdrop::before\s*\{[^}]*backdrop-filter:\s*var\(--floating-filter\)/);
  assert.match(sharedStyles, /\.tw-meeting-msg\s*\{[^}]*backdrop-filter:\s*var\(--glass-bubble-filter\)/);
  assert.match(styles, /\.tw-meeting-panel__nav-item--active/);
  assert.match(styles, /\.tw-meeting-panel__composer/);
  assert.match(styles, /\.tw-meeting-msg--user::after\s*\{[^}]*border-inline-end-width:\s*2px/s);
  assert.doesNotMatch(styles, /monsoon|@import/);
});

test('会议浮窗只展示有语义的会话说明与空闲状态', () => {
  assert.match(view, /tradewind\.meeting\.chairReviewHint/);
  assert.match(panel, /tradewind\.meeting\.status\.waitingConversation/);
  assert.doesNotMatch(panel, /tw-meeting-panel__round/);
  assert.doesNotMatch(panel, /双会话独立保留|可以私聊/);
});
