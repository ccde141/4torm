import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { TextLeafContext } from '../../engine/text-display/TextLeaf';
import { canAnimateChat } from './chat-arrival';

const STREAM_INK_DURATION_MS = 260;
const streamTiming: KeyframeAnimationOptions = {
  id: 'monsoon-stream-ink', duration: STREAM_INK_DURATION_MS, easing: 'cubic-bezier(.28, .38, .45, 1)',
};

interface Batch { start: number; end: number; settled?: boolean }

function InkBatch({ text, batch, settle }: {
  text: string; batch: Batch; settle: (batch: Batch) => void;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (batch.settled) return;
    const el = ref.current;
    if (!canAnimateChat(el) || document.hidden || !el.getClientRects().length
      || window.matchMedia('(forced-colors: active)').matches) {
      settle(batch);
      return;
    }
    // Composite the native glyph and its shadow together on the actual background.
    const motion = el.animate([{ opacity: 0 }, { opacity: 1 }], streamTiming);
    motion.onfinish = () => settle(batch);
    return () => { motion.onfinish = null; motion.cancel(); };
  }, [batch, settle]);
  return <span ref={ref} data-stream-ink="">{text}</span>;
}

/** The complete suffix is present on receipt. Reparsed Markdown and initial history settle directly. */
export function StreamInkText({ text }: { text: string }) {
  const [ink, setInk] = useState<{ value: string; batches: Batch[] }>(() => ({ value: text, batches: [] }));
  if (text !== ink.value) {
    const batches = text.startsWith(ink.value)
      ? [...ink.batches, { start: ink.value.length, end: text.length }] : [];
    setInk({ value: text, batches });
  }
  const settle = useCallback((finished: Batch) => {
    setInk(current => {
      if (!current.batches.includes(finished)) return current;
      const updated = current.batches.map(batch => batch === finished ? { ...batch, settled: true } : batch);
      const firstLive = updated.findIndex(batch => !batch.settled);
      return { value: current.value, batches: firstLive < 0 ? [] : updated.slice(firstLive) };
    });
  }, []);
  if (!ink.batches.length) return text;
  return <>{text.slice(0, ink.batches[0].start)}{ink.batches.map(batch =>
    <InkBatch key={batch.start} batch={batch} text={text.slice(batch.start, batch.end)} settle={settle} />)}</>;
}

export function LiveTextInk({ active, children }: { active: boolean; children: ReactNode }) {
  const [finishing, setFinishing] = useState(active);
  useLayoutEffect(() => {
    if (active) { setFinishing(true); return; }
    if (!finishing) return;
    // Completion and the last text batch may arrive in the same update.
    const timer = window.setTimeout(() => setFinishing(false), STREAM_INK_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [active, finishing]);
  return <TextLeafContext.Provider value={active || finishing ? StreamInkText : null}>{children}</TextLeafContext.Provider>;
}
