import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocale } from '../../../i18n/LocaleContext';
import type { NodeWorkItem } from './node-turn-display';
import { StreamGlyph } from '../../../components/common/StreamGlyph';

export default function TwToolActivityGroup({ items, renderItem, part }: {
  items: NodeWorkItem[];
  renderItem: (item: NodeWorkItem, index: number) => ReactNode;
  part: string;
}) {
  const { t } = useLocale();
  const tools = items.flatMap(item => item.kind === 'tool' ? [item.step] : []);
  const active = tools.findLast(step => step.status === 'running' || step.status === 'pending');
  const running = !!active;
  const failed = tools.some(step => step.status === 'error');
  const [open, setOpen] = useState(running);
  const wasRunning = useRef(running);
  useEffect(() => {
    if (running && !wasRunning.current) setOpen(true);
    wasRunning.current = running;
  }, [running]);
  if (items.length < 2) return <>{items.map(renderItem)}</>;
  const state = running ? t('tradewind.chat.tools.running')
    : failed ? t('tradewind.chat.tools.partialFailure') : t('tradewind.chat.tools.completed');

  return (
    <details className="tw-tool-activity" open={open} data-tw-stream-part={part}
      onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="tw-tool-activity__summary">
        <span className="tw-tool-activity__arrow">›</span>
        {active && <StreamGlyph kind="tool" tool={active.tool} />}
        <span>{t('tradewind.chat.tools.activity', { count: tools.length })}</span>
        <span className="tw-tool-activity__state">{state}</span>
      </summary>
      <div className="tw-tool-activity__body">{items.map(renderItem)}</div>
    </details>
  );
}
