import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { BackdropFadeEdges } from '../../../components/layout/BackdropFadeEdges';
import { useLocale } from '../../../i18n/LocaleContext';
import type { ConvectionTurnMessage } from './ConvectionTurnCard';

export function ConvectionReadingViewport({ messages, children }: {
  messages: ConvectionTurnMessage[];
  children: ReactNode;
}) {
  const { t } = useLocale();
  const viewport = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [showJump, setShowJump] = useState(false);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  }, [messages]);

  return <div className="monsoon-reading-viewport conv__reading-viewport">
    <div ref={viewport} className="chat__messages conv__messages" onScroll={event => {
      const element = event.currentTarget;
      following.current = element.scrollHeight - element.scrollTop - element.clientHeight < 120;
      setShowJump(!following.current);
    }}>{children}</div>
    <BackdropFadeEdges />
    {showJump && <button type="button" className="chat__jump-bottom" aria-label={t('chat.page.jumpBottom')}
      title={t('chat.page.jumpLatest')} onClick={() => {
        const element = viewport.current;
        element?.scrollTo({ top: element.scrollHeight,
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      }}>↓</button>}
  </div>;
}
