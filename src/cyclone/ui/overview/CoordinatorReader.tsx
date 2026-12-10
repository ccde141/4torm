import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { invokeFeature, type CollaborationProbeItem } from '../../../api/collaboration';
import { renderTextWithCode } from '../../../engine/markdown';
import { SecondaryPanelHeader } from '../../../components/common/SecondaryPanelHeader';
import { useConsoleText } from '../console/console-text';
import type { WorkshopSummary } from '../pages/cyclone-page-model';
import { useCyclonePanelSwitch } from '../pages/useCyclonePanelSwitch';
import { useCycloneMessageEntrance } from '../pages/useCycloneMessageEntrance';
import type { CoordinatorCall } from './coordinator-model';
import { CoordinatorConversation } from './CoordinatorConversation';
import { OverviewWorkshop } from './OverviewWorkshop';
import { useOverviewRead } from './useOverviewRead';

export type ReaderSelection = { kind: 'call'; call: CoordinatorCall; title: string }
  | { kind: 'workshop'; workshop: WorkshopSummary; title: string }
  | { kind: 'seat' | 'room'; workshopId: string; id: string; title: string; workshop?: WorkshopSummary };

function readerKey(target: ReaderSelection | null) {
  if (!target) return null;
  if (target.kind === 'call') return 'call:' + target.call.id;
  if (target.kind === 'workshop') return 'workshop:' + target.workshop.id;
  return JSON.stringify([target.workshopId, target.kind, target.id]);
}

export function CoordinatorReader({ selection, active, calls, operations, uncertain, onOpenWorkshop, onSelect, onOpenSource, onClose }: {
  selection: ReaderSelection | null; active: boolean; calls: CoordinatorCall[]; onOpenSource?(sessionId: string): void;
  operations?: CollaborationProbeItem[]; uncertain: boolean; onOpenWorkshop(id: string): void;
  onSelect(selection: ReaderSelection): void; onClose(): void;
}) {
  const text = useConsoleText();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [lastSelection, setLastSelection] = useState(selection);
  const retained = selection ?? lastSelection;
  const { panelRef, switchPanel } = useCyclonePanelSwitch<HTMLDivElement>();
  const key = readerKey(selection);
  useLayoutEffect(() => { if (key && panelRef.current) panelRef.current.scrollTop = 0; }, [key, panelRef]);
  const select = (next: ReaderSelection) => switchPanel(() => onSelect(next), readerKey(next) === key);
  const parentWorkshop = retained && (retained.kind === 'seat' || retained.kind === 'room') ? retained.workshop : undefined;
  useEffect(() => {
    if (selection) { setLastSelection(selection); dialog.current?.showModal(); }
    else dialog.current?.close();
  }, [selection]);
  return <dialog ref={dialog} className="cy-overview__reader glass-chat-panel" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); switchPanel(onClose, true); }}
    onClose={event => { if (!event.currentTarget.open && selection) switchPanel(onClose, true); }}>
    <SecondaryPanelHeader title={retained?.title ?? ''} titleId={titleId}
      context={retained?.kind === 'workshop' ? text('工作室概况', 'Workshop overview') : text('会话记录 · 只读', 'Conversation record · read only')}
      closeLabel={text('关闭', 'Close')} onClose={() => switchPanel(onClose, true)} />
    <div className="cy-overview__reader-body" ref={panelRef}>
      {parentWorkshop && <button data-cyclone-nav className="cy-overview__action cy-overview__back"
        onClick={() => select({ kind: 'workshop', workshop: parentWorkshop, title: parentWorkshop.title })}>← {parentWorkshop.title}</button>}
      {retained?.kind === 'workshop'
      ? <OverviewWorkshop key={retained.workshop.id} workshop={retained.workshop} active={active && !!selection}
        operations={operations} uncertain={uncertain} onOpen={() => onOpenWorkshop(retained.workshop.id)} onRead={select} />
      : retained?.kind === 'call'
      ? <CoordinatorConversation key={retained.call.id} call={retained.call} calls={calls} active={active && !!selection} viewport={panelRef}
        onSelect={call => select({ kind: 'call', call, title: call.sourceTitle || retained.title })} onOpenSource={onOpenSource} />
      : retained && <StoredConversation key={`${retained.workshopId}:${retained.kind}:${retained.id}`}
        active={active && !!selection} target={retained} viewport={panelRef} switchPage={switchPanel} />}</div>
  </dialog>;
}

interface StoredMessage {
  id?: string; role?: string; content?: string; text?: string; speakerName?: string; speaker?: string;
  reasoning?: string; reasoningContent?: string; toolName?: string;
  toolCalls?: Array<{ name: string; arguments: string }>;
  toolSteps?: Array<{ tool: string; args: Record<string, unknown>; result?: string }>;
}
interface StoredConversationData { messages?: StoredMessage[]; publicMessages?: StoredMessage[] }
type ConversationTarget = { kind: 'seat' | 'room'; workshopId: string; id: string };

function StoredConversation({ target, active, viewport, switchPage }: {
  target: ConversationTarget; active: boolean; viewport: RefObject<HTMLDivElement | null>; switchPage(commit: () => void): void;
}) {
  const text = useConsoleText();
  const [visible, setVisible] = useState(40);
  const key = JSON.stringify([target.workshopId, target.kind, target.id]);
  const result = useOverviewRead(key, active, async signal => {
    const data = await invokeFeature<StoredConversationData>('cyclone', target.kind === 'seat' ? 'readSeat' : 'readRoom', {
      workshopId: target.workshopId, [target.kind === 'seat' ? 'seatId' : 'roomId']: target.id,
    }, undefined, { signal });
    if (!data) throw new Error(text('来源会话已移除，统筹交办记录仍保留。', 'The source conversation was removed. Coordinator records are retained.'));
    return data;
  });
  useCycloneMessageEntrance(viewport, active && result.data ? key : null);
  const messages = result.data?.publicMessages ?? result.data?.messages ?? [];
  const start = Math.max(0, messages.length - visible);
  return <>
    <p className="cy-overview__hint">{text('展示已保存的会话内容；运行中的未落盘片段可能稍后出现。', 'Saved conversation content; in-flight text may appear after it is stored.')}</p>
    {result.error && <p role="alert" className="cy-overview__error">{result.error}</p>}
    {!result.data && !result.error && <p role="status">{text('正在读取会话…', 'Loading conversation…')}</p>}
    {start > 0 && <button data-cyclone-nav className="cy-overview__action" onClick={() => switchPage(() => setVisible(value => value + 40))}>{text('展开更早内容', 'Show earlier content')}</button>}
    {result.data && messages.length === 0 && <p>{text('尚无已保存的发言。', 'No saved messages yet.')}</p>}
    {messages.slice(start).map((message, offset) => {
      const index = start + offset;
      const id = message.id ?? index;
      return <article className="cy-overview__bubble" key={id} data-cyclone-message={index >= messages.length - 40 ? id : undefined}>
        <header><strong>{message.speakerName || message.speaker || (message.role === 'user' ? text('人类 / 来信', 'Human / incoming')
          : message.role === 'tool' ? message.toolName || text('工具回执', 'Tool receipt')
            : message.role === 'system' ? text('系统信息', 'System') : 'Agent')}</strong></header>
        {(message.reasoning || message.reasoningContent) && <details><summary>{text('思考记录', 'Reasoning')}</summary>
          {renderTextWithCode(message.reasoning || message.reasoningContent || '', `reasoning-${index}`)}</details>}
        {message.role === 'tool' ? <details><summary>{text('展开工具回执', 'Read tool receipt')}</summary>
          {renderTextWithCode(message.content ?? '', `tool-${index}`)}</details>
          : renderTextWithCode(message.content ?? message.text ?? '', `message-${index}`)}
        {message.toolCalls?.map((tool, toolIndex) => <details key={toolIndex}><summary>{tool.name}</summary><pre>{tool.arguments}</pre></details>)}
        {message.toolSteps?.map((tool, toolIndex) => <details key={`step-${toolIndex}`}><summary>{tool.tool}</summary>
          <pre>{JSON.stringify(tool.args, null, 2)}</pre>{renderTextWithCode(tool.result ?? '', `step-${index}-${toolIndex}`)}</details>)}
      </article>;
    })}
  </>;
}
