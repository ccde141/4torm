import { watchQuietStream } from './idle-stream-check';

export interface MonsoonBrowserEvent {
  type: string;
  content?: string;
  [key: string]: any;
}

function parseLine(line: string): MonsoonBrowserEvent | undefined {
  if (!line.startsWith('data:')) return undefined;
  const payload = line.slice(5).trim();
  if (!payload) return undefined;
  let event: unknown;
  try { event = JSON.parse(payload); }
  catch { throw new Error('季风 SSE 事件不是有效 JSON'); }
  if (!event || typeof event !== 'object' || Array.isArray(event)
    || typeof (event as { type?: unknown }).type !== 'string') {
    throw new Error('季风 SSE 事件缺少 type');
  }
  const candidate = event as { type: string; content?: unknown };
  if (['token', 'reasoning', 'answer'].includes(candidate.type)
    && typeof candidate.content !== 'string') {
    throw new Error('季风 SSE 事件缺少文本内容');
  }
  return event as MonsoonBrowserEvent;
}

/** A single parser for initial and resumed Monsoon turns. */
export async function* readMonsoonEvents(
  body: ReadableStream<Uint8Array> | null,
  inspectIdle?: (signal: AbortSignal) => Promise<Error | undefined>,
): AsyncGenerator<MonsoonBrowserEvent> {
  if (!body) throw new Error('季风流式响应没有响应体');
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const fragments: string[] = [];
  let interruption: Error | undefined;
  const watch = inspectIdle && watchQuietStream(inspectIdle, error => {
    interruption = error;
    void reader.cancel().catch(() => {});
  });
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (interruption) throw interruption;
      if (done) break;
      watch?.received();
      // A final context frame can span hundreds of chunks. Join each line only once.
      const lines = decoder.decode(value, { stream: true }).split('\n');
      for (let i = 0; i < lines.length - 1; i++) {
        fragments.push(lines[i]!);
        const event = parseLine(fragments.join(''));
        fragments.length = 0;
        if (event) {
          yield event;
          if (event.type === 'done') return;
        }
      }
      if (lines.at(-1)) fragments.push(lines.at(-1)!);
    }
    fragments.push(decoder.decode());
    const event = parseLine(fragments.join(''));
    if (event) yield event;
  } finally {
    watch?.close();
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
