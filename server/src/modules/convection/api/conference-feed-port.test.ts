import assert from 'node:assert/strict';
import test from 'node:test';
import { CollaborationRouter } from '../../../engine/collaboration/router.js';
import type { CollaborationContext } from '../../../engine/collaboration/contracts.js';
import { ConvectionConferenceFeed } from '../application/conference-feed.js';
import { createConvectionModule } from './module.js';
import type { ConvectionSessionService } from '../application/session-service.js';
import { ConvectionDiscussionService, type LiveDiscussionView } from '../application/discussion-service.js';
import type { ConvectionSessionData } from '../infrastructure/session-store.js';
import type { ConvectionCommands } from '../application/round-commands.js';
import type { PreparedConvectionFeed } from './conference-feed-port.js';
import type { ConvectionRunPlan } from '../domain/run-plan.js';

const human: CollaborationContext = {
  actor: { type: 'human', id: 'human', actingAs: 'human' }, audience: 'human',
  enabledFeatures: new Set(['convection']), permissions: new Set(['observe']), requestId: 'feed',
};

test('会议 SSE 订阅与初始快照必须经过中心对流端口', async () => {
  const feed = new ConvectionConferenceFeed();
  const runPlan: ConvectionRunPlan = { mode: 'single', runId: 'run-a', state: 'running',
    roundIndex: 1, totalRounds: 1, currentStepIndex: 0,
    steps: [{ agentId: 'member', roundIndex: 1, state: 'speaking' }] };
  const session = { id: 'conv-a', title: '讨论', topic: '', chairAgentId: 'chair',
    participantAgentIds: ['member'], publicMessages: [], chairMessages: [], runPlan } as ConvectionSessionData;
  const sessions = { list: async () => [{ id: 'conv-a', title: '讨论' }],
    require: async () => session } as ConvectionSessionService;
  const router = new CollaborationRouter([createConvectionModule({
    source: { snapshots: async () => [] },
    commands: {} as ConvectionCommands,
    sessions, discussions: new ConvectionDiscussionService('', sessions,
      () => ({ session, speaker: '', draft: '', round: 'public', runId: 'run-a' })),
    feed,
  })]);
  const prepared = await router.prepareTransport('convection', 'conferenceFeed',
    { sessionId: 'conv-a' }, human) as PreparedConvectionFeed;
  const events: string[] = [];
  const stop = prepared.subscribe(event => events.push(event.type));
  const snapshot = await prepared.snapshot();
  feed.publish({ type: 'session-changed', sessionId: 'conv-a' });
  feed.publish({ type: 'round-start', sessionId: 'conv-other', runId: 'run-b',
    round: 'public', message: '不属于当前会议' });
  feed.publish({ type: 'round-start', sessionId: 'conv-a', runId: 'run-a',
    round: 'public', message: '本会议' });
  feed.publish({ type: 'plan-changed', sessionId: 'conv-a', runPlan: null });
  stop();
  assert.deepEqual(snapshot.sessions.map(room => room.id), ['conv-a']);
  assert.equal(snapshot.live?.activeRound?.runId, 'run-a');
  assert.deepEqual(snapshot.runPlan, runPlan);
  assert.deepEqual(events, ['session-changed', 'round-start', 'plan-changed']);
  assert.equal(feed.listenerCount(), 0);
});

for (const scope of ['public', 'chair'] as const) {
  test(`订阅${scope}时历史、执行检查点、席次与完整草稿固定在缓冲边界`, async () => {
    const feed = new ConvectionConferenceFeed();
    const draft = '长正文'.repeat(6500);
    const session: ConvectionSessionData = { id: 'conv-a', title: '讨论', topic: '', createdAt: '', updatedAt: '',
      chairAgentId: 'chair', participantAgentIds: ['member'], publicMessages: [],
      publicDisplayHistory: [{ speaker: '人类', content: '较早历史', timestamp: 1 }],
      publicExecutionDraft: { speaker: '成员', content: '压缩时刻', timestamp: 2, execution: { status: 'running' } },
      chairMessages: [{ role: 'user', content: '私聊问题' }],
      runPlan: { mode: 'single', runId: 'run-a', state: 'running', roundIndex: 1, totalRounds: 1,
        currentStepIndex: 0, steps: [{ agentId: 'member', roundIndex: 1, state: 'speaking' }] } };
    let live: LiveDiscussionView | null = { session, draft, speaker: '成员', runId: 'run-a', round: scope };
    const sessions = { list: async () => [{ id: 'conv-a' }], require: async () => session } as ConvectionSessionService;
    const router = new CollaborationRouter([createConvectionModule({ source: { snapshots: async () => [] },
      sessions, commands: {} as ConvectionCommands,
      discussions: new ConvectionDiscussionService('', sessions, () => live), feed })]);
    const prepared = await router.prepareTransport('convection', 'conferenceFeed',
      { sessionId: session.id }, human) as PreparedConvectionFeed;
    const buffered: string[] = [];
    const stop = prepared.subscribe(event => {
      if (event.type === 'round-event' && 'chunk' in event.event) buffered.push(event.event.chunk);
    });
    const snapshotPending = prepared.snapshot();
    live.draft += '尾';
    feed.publish({ type: 'round-event', sessionId: session.id, round: scope, runId: live.runId,
      event: scope === 'chair' ? { type: 'chair-token', chunk: '尾' }
        : { type: 'token', agentId: 'member', label: '成员', chunk: '尾' } });
    session.runPlan!.state = 'pause_pending';
    session.publicExecutionDraft.content += '变动';
    session.chairMessages[0].content = '已变化';
    const snapshot = await snapshotPending;
    assert.equal(snapshot.runPlan?.state, 'running');
    assert.deepEqual(snapshot.activeTranscript?.publicMessages.map(row => row.content), ['较早历史', '压缩时刻']);
    assert.equal(snapshot.activeTranscript?.chairMessages[0].content, '私聊问题');
    const captured = (scope === 'chair' ? snapshot.chairLive : snapshot.live)?.messages.at(-1);
    assert.equal(captured?.complete, false);
    assert.equal(captured?.content + buffered.join(''), draft + '尾');
    stop();
    live = null;
    assert.equal((await prepared.snapshot()).activeTranscript, undefined);
  });
}

test('写盘至终答事件间刷新只显示一个承接终答的气泡；重复的前一席仍已完成', () => {
  const record = { speaker: '成员', agentId: 'member', content: '结果', runId: 'run-a', timestamp: 1 };
  const session = { id: 'conv-a', title: '讨论', topic: '', participantAgentIds: ['member'], chairAgentId: 'chair',
    publicMessages: [record, { ...record, timestamp: 2 }], chairMessages: [{ role: 'assistant', content: '答复', runId: 'run-a' }],
    runPlan: { mode: 'multi', runId: 'run-a', state: 'running', currentStepIndex: 2,
      totalRounds: 2, roundIndex: 2, steps: [1, 2].map(roundIndex => ({ roundIndex, agentId: 'member', state: 'completed' })) },
  } as ConvectionSessionData;
  const active: LiveDiscussionView = { session, round: 'public', runId: 'run-a', draft: '结果',
    speaker: '成员', speakingAgentId: 'member', startedStep: 1 };
  const service = new ConvectionDiscussionService('', {} as ConvectionSessionService, () => active);
  assert.deepEqual(service.captureActiveConference(session.id)?.activeTranscript.publicMessages.map(row => row.execution?.status),
    [undefined, 'running']);
  assert.equal(session.publicMessages[1].execution, undefined);
  Object.assign(active, { round: 'chair', speakingAgentId: 'chair', draft: '答复' });
  const chair = service.captureActiveConference(session.id)!;
  assert.deepEqual(chair.activeTranscript.chairMessages, [{ role: 'assistant', content: '答复', runId: 'run-a', streaming: true }]);
  assert.ok(chair.chairLive?.messages.every(message => message.complete !== false));
  active.speakingAgentId = undefined;
  active.draft = '';
  assert.deepEqual(service.captureActiveConference(session.id)?.activeTranscript.chairMessages, session.chairMessages);
});
