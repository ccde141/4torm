import BoundedText from '../../../engine/text-display/BoundedText';
import { StreamGlyph } from '../../../components/common/StreamGlyph';
import { useState } from 'react';
import type { ChatMessage } from '../../../types';
import { useLocale } from '../../../i18n/LocaleContext';
import type { TradewindMessageMotion } from './useTradewindMessageEntrance';

/**
 * ContactCard — 横向联络卡片
 *
 * 对齐季风 DelegateCard 形态：无 avatar，缩进 + 左边色条。
 */
export default function ContactCard({ toolCall, motion }: {
  toolCall: NonNullable<ChatMessage['toolCall']>;
  motion?: TradewindMessageMotion;
}) {
  const { t } = useLocale();
  const [expanded, setExpanded] = useState(false);

  const target = String(toolCall.params?.target ?? t('tradewind.chat.contact.unknown'));
  const status = toolCall.status || 'pending';
  const result = toolCall.result || '';

  const isPending = status === 'pending';
  const isError = status === 'error';
  const color = isPending ? 'var(--color-info)' : isError ? 'var(--color-error)' : 'var(--color-success)';
  const icon = isPending ? '◌' : isError ? '✗' : '✓';
  const label = isPending ? t('tradewind.chat.contact.waiting')
    : isError ? t('tradewind.chat.contact.failed') : t('tradewind.chat.contact.replied');

  return (
    <div className="tw-chat-row tw-chat-row--assistant" style={{ paddingLeft: '38px' }} {...motion}>
      <div className="tw-chat-bubble" style={{ borderLeft: `3px solid ${color}`, padding: 0, overflow: 'hidden', minWidth: '240px' }}>
        <button
          className="tw-tool-card__header"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
        >
          <span className="tw-tool-card__status-dot" style={{ color }}>{isPending ? <StreamGlyph kind="tool" tool="contact" /> : icon}</span>
          <span className="tw-tool-card__label">{t('tradewind.chat.contact.label')}</span>
          <span className="tw-tool-card__name">{target}</span>
          <span className="tw-tool-card__status">{label}</span>
          <span className={`tw-tool-card__arrow${expanded ? ' tw-tool-card__arrow--open' : ''}`}>▶</span>
        </button>

        {/* 折叠态预览 */}
        {!expanded && !isPending && result && (
          <div className="tw-tool-card__preview" data-tw-stream-part="contact/result">
            {result.slice(0, 120)}{result.length > 120 ? '...' : ''}
          </div>
        )}

        {/* 展开态完整回复 */}
        {expanded && result && (
          <div className="tw-tool-card__body" data-tw-stream-part="contact/result">
            <pre className="tw-tool-card__pre" style={{ maxHeight: '300px' }}>
              <BoundedText text={(result) ?? ''} />
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
