import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const gate = fs.readFileSync('src/tradewind/ui/canvas/nodes/HumanGateNode.tsx', 'utf8');
const output = fs.readFileSync('src/tradewind/ui/canvas/nodes/OutputNode.tsx', 'utf8');
const canvas = fs.readFileSync('src/tradewind/ui/canvas/TradeWindCanvas.tsx', 'utf8');
const page = fs.readFileSync('src/tradewind/ui/pages/TradeWindPage.tsx', 'utf8');
const styles = fs.readFileSync('src/tradewind/ui/canvas/node-feedback.css', 'utf8');
const panelStyles = fs.readFileSync('src/styles/components/tradewind-panels.css', 'utf8');
const meetingPanel = fs.readFileSync('src/tradewind/ui/meeting/MeetingPanelView.tsx', 'utf8');
const replyStatus = fs.readFileSync('src/tradewind/ui/chat/TradewindReplyStatus.tsx', 'utf8');

test('暂停点采用紧凑状态条并使用明确介入动作', () => {
  assert.match(gate, /tw-node__state-line/);
  assert.match(gate, /tradewind\.canvas\.gate\.waitingReview/);
  assert.match(gate, /tradewind\.canvas\.gate\.waitingEnvelope/);
  assert.match(gate, /tradewind\.canvas\.gate\.review/);
  assert.doesNotMatch(gate, /✏️ 编辑/);
});

test('output 节点消费工作流终态并等待信封全量交接', () => {
  assert.match(canvas, /executionPhase/);
  assert.match(output, /runtimePhase/);
  assert.match(output, /tradewind\.canvas\.output\.waiting/);
  assert.doesNotMatch(output, /等待工作流抵达/);
  assert.match(output, /tradewind\.canvas\.output\.reached/);
  assert.match(output, /tradewind\.canvas\.output\.missed/);
});

test('信风近期持续态接入集中 motion 节拍', () => {
  assert.match(styles, /\.tw-node--gate-waiting > \.tw-node__face\s*\{[^}]*var\(--motion-loop-duration\)[^}]*var\(--motion-loop-ease\)/s);
  assert.match(meetingPanel, /<MeetingRailGlyph feedback=/);
  assert.match(meetingPanel, /<TradewindReplyStatus label=/);
  assert.match(replyStatus, /<StreamGlyph kind=/);
  assert.doesNotMatch(panelStyles, /tw-meeting-panel__(?:nav|status)-pulse/);
});

test('工具栏和画布只使用当前工作流状态，运行查看独立于编辑草稿', () => {
  const editor = fs.readFileSync('src/tradewind/ui/workspace/WorkflowEditor.tsx', 'utf8');
  const controller = fs.readFileSync('src/tradewind/ui/workspace/useTradeWindWorkspace.ts', 'utf8');
  assert.match(controller, /useExecution\(store\.workflowId\)/);
  assert.match(page, /running=\{execution\.running\}/);
  assert.match(editor, /executionPhase=\{execution\.phase\}/);
  assert.match(page, /WorkflowRuntimeView/);
});
