import { useCallback, useState } from 'react';
import BoundedText from '../../../../engine/text-display/BoundedText';
import { readWorkflowRunEvent } from './records-client';
import { useRecordQuery } from './useRecordQuery';
import { recordWords } from './record-copy';

interface Props { workflowId: string; executionId: string; eventOffset: number; english: boolean }

export function RecordEventBody({ workflowId, executionId, eventOffset, english }: Props) {
  const [offsets, setOffsets] = useState([0]);
  const offset = offsets.at(-1) ?? 0;
  const load = useCallback((signal: AbortSignal) => readWorkflowRunEvent(workflowId, executionId, eventOffset, offset, signal),
    [workflowId, executionId, eventOffset, offset]);
  const query = useRecordQuery(`${workflowId}:${executionId}:${eventOffset}:${offset}`, load);
  const w = recordWords(english);
  return <div className="tw-record-event-body">
    {query.loading && <p role="status">{w.loading}</p>}
    {query.error && <p role="alert" className="tw-record-error">{query.error}</p>}
    {query.data && <>
      {query.data.text ? <RawFragment key={offset} id={`${executionId}:${eventOffset}:${offset}`}
        text={query.data.text} words={w} /> : <p>{w.noPayload}</p>}
      {(offset > 0 || query.data.nextOffset !== undefined) && <nav className="tw-record-pagination" aria-label={w.fragment}>
        <button disabled={offsets.length === 1} onClick={() => setOffsets(previous => previous.slice(0, -1))}>{w.before}</button>
        <span>{offsets.length}</span>
        <button disabled={query.data.nextOffset === undefined} onClick={() => {
          const next = query.data?.nextOffset;
          if (next !== undefined) setOffsets(previous => [...previous, next]);
        }}>{w.after}</button>
      </nav>}
    </>}
  </div>;
}

function RawFragment({ id, text, words }: { id: string; text: string; words: ReturnType<typeof recordWords> }) {
  const [copyStatus, setCopyStatus] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus(words.copied);
    } catch {
      setCopyStatus(words.copyError);
    }
  }
  return <div className="tw-record-event-body__fragment">
    <div className="tw-record-event-body__actions">
      <span role="status">{copyStatus}</span>
      <button type="button" onClick={() => void copy()}>{words.copyFragment}</button>
    </div>
    <pre><BoundedText id={id} text={text} /></pre>
  </div>;
}
