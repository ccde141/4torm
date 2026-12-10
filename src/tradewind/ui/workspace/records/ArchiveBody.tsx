import { useCallback, useMemo, useState } from 'react';
import BoundedText from '../../../../engine/text-display/BoundedText';
import MarkdownText from '../../../../engine/text-display/MarkdownText';
import { readWorkflowRunArchive, type WorkflowRunArchive } from './records-client';
import { useRecordQuery } from './useRecordQuery';
import { recordWords } from './record-copy';
import { archiveConversationItems, archivePageDisplay, type ArchiveMessage } from './archive-conversation-view';
import ToolResultImages from '../../../../components/common/ToolResultImages';
import type { ToolMediaScope } from '../../../../engine/tool-media';
import './archive-conversation.css';

interface ArchiveBodyProps {
  workflowId: string; executionId: string; archive: WorkflowRunArchive; english: boolean; refreshKey: string;
}
interface ArchiveCursor { offset: number; revision?: string; carry?: string }

export function ArchiveBody(props: ArchiveBodyProps) {
  const { workflowId, executionId, archive: { kind, nodeId, round } } = props;
  return <ArchivePages key={JSON.stringify([workflowId, executionId, kind, nodeId, round])} {...props} />;
}

function ArchivePages({ workflowId, executionId, archive, english, refreshKey }: ArchiveBodyProps) {
  const [cursors, setCursors] = useState<ArchiveCursor[]>([{ offset: 0 }]);
  const cursor = cursors.at(-1)!;
  const { offset, revision: expectedRevision } = cursor;
  const { kind, nodeId, round } = archive;
  const load = useCallback((signal: AbortSignal) => readWorkflowRunArchive(workflowId, executionId,
    { kind, nodeId, round }, offset, { revision: expectedRevision, signal }),
  [workflowId, executionId, kind, nodeId, round, offset, expectedRevision]);
  const query = useRecordQuery(JSON.stringify([workflowId, executionId, kind, nodeId, round, offset]), load,
    offset === 0 ? refreshKey : '');
  const data = query.data;
  const revision = data?.revision;
  const complete = offset === 0 && data?.nextOffset === undefined;
  const page = useMemo(() => data && archivePageDisplay(data.text, complete, kind, data.presentation,
    revision && revision === cursor.revision ? cursor.carry : undefined), [data, complete, kind, revision, cursor]);
  const w = recordWords(english);
  return <div className="tw-record-archive-body">
    {query.loading && <p role="status">{w.loading}</p>}
    {query.error && <p role="alert" className="tw-record-error">{query.error}</p>}
    {data && page && <ArchiveText key={offset} text={data.text} complete={complete} display={page.display}
      nodeContext={kind === 'node-context'}
      mediaScope={nodeId ? { feature: 'tradewind', workflowId, executionId, nodeId,
        kind: kind === 'meeting' ? 'meeting' : 'node', ...(round !== undefined ? { round: String(round) } : {}) } : undefined}
      english={english} />}
    {(offset > 0 || data?.nextOffset !== undefined) && <nav className="tw-record-pagination" aria-label={w.fragment}>
      <button type="button" disabled={cursors.length === 1}
        onClick={() => setCursors(previous => previous.slice(0, -1))}>{w.before}</button>
      <span>{w.fragment} {cursors.length}</span>
      <button type="button" disabled={query.loading || data?.nextOffset === undefined} onClick={() => {
        if (data?.nextOffset !== undefined && page) {
          const next = { offset: data.nextOffset, revision, carry: page.carry };
          setCursors(previous => [...previous, next]);
        }
      }}>{w.after}</button>
    </nav>}
  </div>;
}

function ArchiveText({ text, complete, display, english, mediaScope, nodeContext }: {
  text: string; complete: boolean; display: ReturnType<typeof archivePageDisplay>['display'];
  english: boolean; mediaScope?: ToolMediaScope; nodeContext: boolean;
}) {
  if (display.kind === 'unavailable') return <p className="tw-record-empty">{english
    ? 'This record cannot be displayed right now. Refresh and try again.' : '记录内容暂时无法显示，请刷新后重试。'}</p>;
  if (display.kind === 'fragment') return <>
    <p className="tw-archive-note">{complete
      ? (english ? 'Unrecognized record format. Showing the original content.' : '无法识别记录格式，已显示原始内容。')
      : (english ? 'Showing the original text for this page.' : '此页显示原始记录片段。')}</p>
    <ArchiveSource text={display.text} />
  </>;
  return <>
    {display.items.length ? <div className="tw-archive-transcript">
      {archiveConversationItems(display.items, nodeContext).map(item => item.kind === 'tools'
        ? <ArchiveTools key={item.index} firstIndex={item.index} messages={item.messages} english={english} mediaScope={mediaScope} />
        : <ArchiveBubble key={item.index} message={item.message} index={item.index}
          question={item.kind === 'question' ? item.message.question : undefined}
          english={english} mediaScope={mediaScope} />)}
    </div> : <p className="tw-record-empty">{english ? 'No saved content.' : '没有已保存的正文。'}</p>}
    <details className="tw-archive-raw">
      <summary>{english ? 'Original record' : '原始记录'}</summary>
      <ArchiveSource text={text} />
    </details>
  </>;
}

function ArchiveMetadata({ message, english }: { message: ArchiveMessage; english: boolean }) {
  return <>
    {message.scope && <span>{message.scope === 'chair' ? (english ? 'Assistant chat' : '会议助理私聊')
      : (english ? 'Meeting' : '会议')}</span>}
    {message.timestamp !== undefined && <time>{message.timestamp}</time>}
    {message.envelopeId && <code>{message.envelopeId}</code>}
  </>;
}

function ArchiveBubble({ message, index, english, mediaScope, question }: {
  message: ArchiveMessage; index: number; english: boolean; mediaScope?: ToolMediaScope;
  question?: ArchiveMessage['question'];
}) {
  const user = message.role === 'user';
  const label = question ? (english ? 'Question' : '询问') : user ? (english ? 'Input' : '输入') : message.role === 'assistant' ? 'Agent'
    : message.role ?? (english ? 'Output' : '交付');
  return <article className="tw-archive-bubble" data-side={user ? 'human' : 'agent'} data-archive-question={question ? true : undefined}>
    <header className="tw-archive-meta"><strong>{message.source ?? label}</strong>
      <ArchiveMetadata message={message} english={english} /></header>
    <MarkdownText text={message.content} id={`archive-message-${index}`} />
    {question && <div className="tw-archive-question__details">
      {!!question.options?.length && <span>{question.options.join(' · ')}</span>}
      {question.reply !== undefined && <span>{english ? 'Answered' : '已回答'} · <BoundedText text={question.reply} /></span>}
      {question.error && <span>{english ? 'Question failed' : '询问未完成'} · <BoundedText text={question.error} /></span>}
    </div>}
    <ArchiveImages message={message} scope={mediaScope} />
  </article>;
}

function ArchiveTools({ messages, english, mediaScope, firstIndex }: {
  messages: ArchiveMessage[]; english: boolean; mediaScope?: ToolMediaScope; firstIndex: number;
}) {
  const names = [...new Set(messages.flatMap(message => message.toolName ? [message.toolName] : []))];
  const tools = messages.filter(message => message.role === 'tool').length;
  return <details className="tw-archive-tools">
    <summary><strong>{tools ? (english ? 'Tool records' : '工具记录') : (english ? 'Work notes' : '工作说明')}</strong>
      {tools > 0 && <span>{tools}</span>}
      {!!names.length && <code>{names.join(' · ')}</code>}
    </summary>
    <ol>
      {messages.map((message, index) => <li key={index}>
        <header className="tw-archive-meta"><strong>{message.role === 'assistant' ? (english ? 'Work note' : '工作说明')
          : message.toolName ?? message.source ?? (english ? 'Tool' : '工具')}</strong>
          <ArchiveMetadata message={message} english={english} /></header>
        {message.content && (message.role === 'assistant' ? <MarkdownText text={message.content} id={`archive-note-${firstIndex + index}`} />
          : <ArchiveSource text={message.content} />)}
        <ArchiveImages message={message} scope={mediaScope} />
      </li>)}
    </ol>
  </details>;
}

function ArchiveImages({ message, scope }: { message: ArchiveMessage; scope?: ToolMediaScope }) {
  return scope && !!message.toolImages?.length ? <ToolResultImages images={message.toolImages} scope={scope} /> : null;
}

function ArchiveSource({ text }: { text: string }) {
  return <pre className="tw-archive-source"><BoundedText text={text} /></pre>;
}
