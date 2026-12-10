import { useState } from 'react';
import { resolveMessage, type Locale } from '../../i18n/locale';
import type { ChatMessage, ToolStep } from '../../types';
import { formatStreamFacts, formatStreamStatus, getToolTarget } from './stream-status';
import { monsoonStreamCopy, streamFactKey } from './monsoon-stream-copy';
import { StreamGlyph } from '../common/StreamGlyph';
import { useStreamElapsed } from '../../lib/use-stream-elapsed';

function findRunningStep(steps: ToolStep[] | undefined): ToolStep | undefined {
  return steps?.findLast(step => step.status === 'running');
}

export default function ExecutionStatusBar({ message, label: suppliedLabel, target: suppliedTarget, locale }: {
  message?: ChatMessage;
  label?: string;
  target?: string;
  locale?: Locale;
}) {
  const language = locale ?? 'zh-CN';
  const phase = message?.streamingPhase;
  const turn = message?.id ?? message?.phaseStartedAt;
  const [copyVisit, setCopyVisit] = useState({ turn, phase, occurrence: 0 });
  let { occurrence } = copyVisit;
  if (copyVisit.turn !== turn || copyVisit.phase !== phase) {
    occurrence = copyVisit.turn === turn ? occurrence + 1 : 0;
    setCopyVisit({ turn, phase, occurrence });
  }
  const timed = useStreamElapsed(phase ? message?.phaseStartedAt : undefined);
  const elapsed = timed ?? message?.phaseElapsed;
  const status = suppliedLabel ?? (message?.streamingStatus || undefined);
  const running = findRunningStep(message?.toolSteps);
  const tool = message?.streamingTool || running?.tool;
  const toolPhase = phase === 'tool-preparing' || phase === 'tool-exec';
  const stage = phase ? resolveMessage(language, streamFactKey[phase]) : undefined;
  const mayRotate = !status && (phase === 'llm-waiting' || phase === 'reasoning' || phase === 'model-output');
  // Tool evidence also distinguishes returns batched into one render. Clock corrections leave the seed alone.
  const copyCycle = occurrence + (message?.toolSteps?.length ?? 0);
  const copySeed = copyCycle && turn !== undefined ? `${turn}:${copyCycle}` : turn;
  const statusHasTool = phase === 'team-waiting' && tool;
  const label = phase && (toolPhase || !status)
    ? statusHasTool ? formatStreamStatus(phase, 0, tool, undefined, locale)
      : resolveMessage(language, monsoonStreamCopy(phase, elapsed ?? 0, copySeed))
    : status;
  if (!label) return null;
  const visibleTarget = suppliedTarget ?? (toolPhase && running?.tool === tool ? getToolTarget(running?.args) : undefined);
  const displayTool = toolPhase ? tool : undefined;
  const facts = formatStreamFacts(elapsed ?? 0, phase === 'tool-preparing' ? message?.streamingArgumentChars : undefined, locale);
  const factText = [label === stage || (!status && statusHasTool) ? undefined : stage,
    elapsed !== undefined && Number.isFinite(elapsed) && elapsed >= 1 ? facts.time : undefined,
    facts.size].filter(Boolean).join(' · ');
  const kind = toolPhase || phase === 'memory-recalling' || phase === 'team-waiting' || phase === 'delegation-waiting' ? 'tool'
    : phase === 'model-output' ? 'streaming' : phase === 'reasoning' ? 'reasoning' : 'waiting';
  const glyphTool = phase === 'memory-recalling' ? 'memory_recall'
    : phase === 'team-waiting' ? 'team_wait' : phase === 'delegation-waiting' ? 'check_delegation' : tool;

  return (
    <div className="chat__execution-status stream-feedback stream-feedback--floating">
      <span className="sr-only" role="status">{[status ?? stage, displayTool].filter(Boolean).join(' · ')}</span>
      <div className="stream-feedback__main">
        <StreamGlyph kind={kind} tool={glyphTool} />
        {displayTool && <code className="stream-feedback__tool">{displayTool}</code>}
        <span key={label} className={`stream-feedback__copy${mayRotate && (elapsed ?? 0) >= 5 ? ' stream-feedback__copy--rotate' : ''}`}>
          {label}
        </span>
        {visibleTarget && <span className="stream-feedback__target" title={visibleTarget}>{visibleTarget}</span>}
      </div>
      {stage && factText && <span className="stream-feedback__fact" aria-live="off">{factText}</span>}
    </div>
  );
}
