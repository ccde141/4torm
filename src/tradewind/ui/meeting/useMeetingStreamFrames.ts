import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { getToolTarget } from '../../../lib/stream-feedback';
import type { ReplyFeedback } from '../chat/reply-feedback';
import type { MeetingChairMessage, MeetingMessage, ToolStep } from './meeting-client';
import { applyChairStreamSnapshot } from './meeting-reasoning';

interface PublicStreamState {
  currentLabel: string;
  streamContent: string;
  reasoningContent: string;
  pendingTools: ToolStep[];
}

interface ChairStreamState {
  streamContent: string;
  reasoningContent: string;
}

/** Flush both conversation drafts and the minutes independently while coalescing rapid stream chunks. */
export function useMeetingStreamFrames(
  setPublicMsgs: Dispatch<SetStateAction<MeetingMessage[]>>,
  setChairMsgs: Dispatch<SetStateAction<MeetingChairMessage[]>>,
) {
  const publicStreamRef = useRef<PublicStreamState>({
    currentLabel: '', streamContent: '', reasoningContent: '', pendingTools: [],
  });
  const chairStreamRef = useRef<ChairStreamState>({ streamContent: '', reasoningContent: '' });
  const streamFrameRef = useRef<number | null>(null);
  const dirtyFramesRef = useRef({ public: false, chair: false, summary: false });
  const summaryStreamRef = useRef('');

  useEffect(() => () => {
    if (streamFrameRef.current !== null) cancelAnimationFrame(streamFrameRef.current);
  }, []);

  const updateLastPublic = useCallback((mutate: (last: MeetingMessage) => MeetingMessage) => {
    const label = publicStreamRef.current.currentLabel;
    setPublicMsgs(prev => {
      if (prev.length === 0 || !label) return prev;
      // 找到当前正在 streaming 的消息（按 speaker + streaming 标志匹配）
      const idx = prev.findLastIndex
        ? prev.findLastIndex(m => m.speaker === label && m.streaming)
        : (() => { for (let i = prev.length - 1; i >= 0; i--) { if (prev[i].speaker === label && prev[i].streaming) return i; } return -1; })();
      if (idx < 0) return prev;
      const next = [...prev];
      next[idx] = mutate(prev[idx]);
      return next;
    });
  }, [setPublicMsgs]);

  const flushStreamFrame = useCallback(() => {
    if (streamFrameRef.current !== null) cancelAnimationFrame(streamFrameRef.current);
    streamFrameRef.current = null;
    const publicStream = publicStreamRef.current;
    if (dirtyFramesRef.current.public && publicStream.currentLabel) {
      const content = publicStream.streamContent;
      const reasoning = publicStream.reasoningContent;
      updateLastPublic(last => ({ ...last, content, reasoning }));
    }
    dirtyFramesRef.current.public = false;
    if (dirtyFramesRef.current.summary) {
      const content = summaryStreamRef.current;
      setPublicMsgs(prev => {
        const last = prev[prev.length - 1];
        if (last?.speaker === '[会议助理总结]' && last.streaming) {
          const next = [...prev];
          next[next.length - 1] = { ...last, content };
          return next;
        }
        return [...prev, { speaker: '[会议助理总结]', content, timestamp: Date.now(), streaming: true }];
      });
    }
    dirtyFramesRef.current.summary = false;
    if (dirtyFramesRef.current.chair) {
      const chairStream = chairStreamRef.current;
      const chairContent = chairStream.streamContent;
      const chairReasoning = chairStream.reasoningContent;
      setChairMsgs(prev => applyChairStreamSnapshot(prev, chairContent, chairReasoning));
    }
    dirtyFramesRef.current.chair = false;
  }, [setChairMsgs, setPublicMsgs, updateLastPublic]);

  const scheduleStreamFrame = useCallback((target: 'public' | 'chair' | 'summary') => {
    dirtyFramesRef.current[target] = true;
    if (streamFrameRef.current !== null) return;
    streamFrameRef.current = requestAnimationFrame(flushStreamFrame);
  }, [flushStreamFrame]);

  return { publicStreamRef, chairStreamRef, summaryStreamRef, updateLastPublic, flushStreamFrame, scheduleStreamFrame };
}

export function restoredPublicReply(stream: PublicStreamState): ReplyFeedback | undefined {
  if (!stream.currentLabel) return undefined;
  const tool = stream.pendingTools.findLast(step => step.status === 'running');
  if (tool) return { phase: 'tool-exec', tool: tool.tool, target: getToolTarget(tool.args) };
  if (stream.streamContent) return { phase: 'streaming' };
  if (stream.reasoningContent) return { phase: 'reasoning' };
  return { phase: 'waiting' };
}
