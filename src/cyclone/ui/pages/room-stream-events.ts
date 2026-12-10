import { applyModelRequest, type ModelUsageProgress } from '../../../lib/model-usage';
import type { CompactionActivity } from '../../../components/common/compaction-activity';
import { reduceCycloneCompaction } from './cyclone-compaction-activity';
import { formatStreamStatus } from '../../../components/chat/stream-status';
import { getToolTarget } from '../../../lib/stream-feedback';
import type { Locale } from '../../../i18n/locale';
import type { CycloneUsage } from './cyclone-token-usage';
import { compactionFeedbackEvent } from '../../../components/common/compaction-feedback';
import { projectContactResult } from './contact-result';
import { markCyclonePhase, type CycloneStreamState } from './cyclone-stream-feedback';
import {
  appendRoomDispatch, appendRoomText, appendRoomTool, completeRoomTool,
  reconcileRoomAnswer, type FeedTool, type RoomReplySegment,
} from './room-reply-segments';

export interface FeedMsg {
  timestamp?: number;
  key: string;
  sourceIndex?: number;
  turnId?: string;
  speaker: string;
  content: string;
  isHuman: boolean;
  isArchiveSummary?: boolean;
  compactionId?: string;
  streaming?: boolean;
  phase?: string;
  streamFeedback?: CycloneStreamState;
  reasoning?: string;
  kind?: 'dispatch-result' | 'membership';
  dispatchId?: string;
  seatId?: string;
  membershipAction?: 'joined' | 'left';
  tools: FeedTool[];
  segments?: RoomReplySegment[];
  continued?: boolean;
}

export interface RoomEventState {
  modelUsage?: ModelUsageProgress;
  roundFeed: FeedMsg[];
  activeSpeaker: string;
  tokenUsage?: CycloneUsage | null;
  lastKnownTokenUsage?: CycloneUsage;
  compactionNotice?: string | null;
  compaction?: CompactionActivity | null;
}

export function applyRoomEvent(ev: any, state: RoomEventState, locale: Locale = 'zh-CN'): void {
  state.compaction = reduceCycloneCompaction(state.compaction, ev);
  const feedback = compactionFeedbackEvent(ev);
  if (feedback !== undefined) state.compactionNotice = feedback;
  const feed = state.roundFeed;
  switch (ev.type) {
    case 'compact-start':
      updateSpeaker(feed, state.activeSpeaker, message => { message.phase = ''; message.streamFeedback = undefined; });
      break;
    case 'compact-done':
      if (ev.operation === 'compact' && typeof ev.id === 'string' && typeof ev.summary === 'string' && ev.summary.trim()) {
        updateSpeaker(feed, state.activeSpeaker, message => {
          const segments = message.segments ??= [];
          if (!segments.some(segment => segment.kind === 'compaction' && segment.id === ev.id)) {
            segments.push({ kind: 'compaction', id: ev.id, summary: ev.summary,
              reasoningOffset: message.reasoning?.length ?? 0 });
          }
        });
      }
      break;
    case 'model-request':
      state.modelUsage = applyModelRequest(state.modelUsage, ev.request);
      if (ev.request.purpose === 'conversation' && ev.request.usage) state.lastKnownTokenUsage = ev.request.usage;
      break;
    case 'usage':
      state.tokenUsage = ev.usage ?? null;
      if (ev.usage) state.lastKnownTokenUsage = ev.usage;
      break;
    case 'seat-start':
      state.activeSpeaker = ev.speaker;
      feed.push({ key: ev.turnId || `intro-${ev.speaker}-${feed.length}`, turnId: ev.turnId,
        speaker: ev.speaker, content: '', isHuman: false, streaming: true,
        phase: formatStreamStatus('llm-waiting', 0, undefined, undefined, locale),
        streamFeedback: markCyclonePhase(undefined, 'llm-waiting'), tools: [], segments: [] });
      break;
    case 'seat-waiting': updateSpeaker(feed, ev.speaker, message => {
      message.phase = locale === 'en-US' ? "Waiting for this Agent's current task" : '等待同一 Agent 的当前任务结束';
      message.streamFeedback = markCyclonePhase(message.streamFeedback, 'waiting-agent');
    }); break;
    case 'token': updateSpeaker(feed, state.activeSpeaker, message => {
      message.content += ev.content; appendRoomText(message.segments!, ev.content);
      message.phase = formatStreamStatus('model-output', 0, undefined, undefined, locale);
      message.streamFeedback = markCyclonePhase(message.streamFeedback, 'model-output');
    }); break;
    case 'reasoning': updateSpeaker(feed, state.activeSpeaker, message => {
      message.reasoning = (message.reasoning || '') + ev.content;
      message.phase = formatStreamStatus('model-output', 0, undefined, undefined, locale);
      message.streamFeedback = markCyclonePhase(message.streamFeedback, 'reasoning');
    }); break;
    case 'tool-progress': updateSpeaker(feed, ev.speaker, message => {
      message.phase = formatStreamStatus('tool-preparing', Math.round((ev.elapsed || 0) / 1000), ev.tool, ev.argumentChars, locale);
      message.streamFeedback = markCyclonePhase(message.streamFeedback, 'tool-preparing',
        { tool: ev.tool, argumentChars: ev.argumentChars }, ev.elapsed);
    }); break;
    case 'tool-call': updateSpeaker(feed, state.activeSpeaker, message => {
      message.tools.push({ tool: ev.tool, args: ev.args, status: 'running' });
      appendRoomTool(message.segments!, ev.tool, ev.args);
      message.phase = formatStreamStatus('tool-exec', 0, ev.tool, undefined, locale);
      message.streamFeedback = markCyclonePhase(message.streamFeedback, 'tool-exec', { tool: ev.tool, target: getToolTarget(ev.args) });
    }); break;
    case 'heartbeat': updateSpeaker(feed, ev.speaker, message => {
      const phase = ev.phase === 'tool-exec' ? 'tool-exec' : 'llm-waiting';
      const tool = phase === 'tool-exec' ? message.tools.findLast(item => item.status === 'running') : undefined;
      message.phase = formatStreamStatus(phase, Math.round((ev.elapsed || 0) / 1000), tool?.tool, undefined, locale);
      message.streamFeedback = markCyclonePhase(message.streamFeedback, phase, { tool: tool?.tool, target: getToolTarget(tool?.args) }, ev.elapsed);
    }); break;
    case 'tool-result': updateSpeaker(feed, state.activeSpeaker, message => {
      completeTool(message, ev); completeRoomTool(message.segments!, ev.result, ev.ok, ev.toolImages);
      message.phase = formatStreamStatus('llm-waiting', 0, undefined, undefined, locale);
      message.streamFeedback = markCyclonePhase(message.streamFeedback, 'llm-waiting');
    }); break;
    case 'dispatch-created': updateSpeaker(feed, state.activeSpeaker,
      message => appendRoomDispatch(message.segments!, ev.dispatch.id)); break;
    case 'seat-done':
      updateSpeaker(feed, ev.speaker, message => {
        message.content = ev.content || message.content; reconcileRoomAnswer(message.segments!, message.content);
        message.streaming = false; message.phase = ''; message.streamFeedback = undefined;
      });
      state.activeSpeaker = ''; break;
    case 'input-accepted': {
      const input = [...feed].reverse().find(message => message.isHuman);
      if (input && typeof ev.timestamp === 'number') input.timestamp = ev.timestamp;
      break;
    }
    case 'error': feed.push({ key: `error-${feed.length}`, speaker: '系统', content: ev.message, isHuman: false, tools: [] }); break;
  }
}

function updateSpeaker(feed: FeedMsg[], speaker: string, update: (message: FeedMsg) => void): void {
  const message = feed[feed.length - 1];
  if (message?.speaker === speaker) update(message);
}

function completeTool(message: FeedMsg, ev: any): void {
  for (let index = message.tools.length - 1; index >= 0; index--) {
    if (message.tools[index].status === 'running') {
      const tool = message.tools[index];
      const status = tool.tool === 'contact' || tool.tool === 'contact_read'
        ? projectContactResult(ev.result, ev.ok).status : ev.ok ? 'success' : 'error';
      message.tools[index] = { ...tool, result: ev.result, toolImages: ev.toolImages, status };
      return;
    }
  }
}
