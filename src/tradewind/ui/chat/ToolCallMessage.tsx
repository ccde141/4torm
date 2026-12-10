import BoundedText from '../../../engine/text-display/BoundedText';
import { StreamGlyph } from '../../../components/common/StreamGlyph';
import { useMemo, useState } from 'react';
import { toolOutputSummary } from '../../../engine/text-display/tool-output';
import type { ChatMessage } from '../../../types';
import FileDiffCard, { parseFileEdit } from './FileDiffCard';
import { useLocale } from '../../../i18n/LocaleContext';
import type { ToolMediaScope } from '../../../engine/tool-media';
import ToolResultImages from '../../../components/common/ToolResultImages';
import type { TradewindMessageMotion } from './useTradewindMessageEntrance';

/**
 * ToolCallMessage — 信风工具调用卡片
 *
 * 对齐季风：avatar(🔧) + bubble 结构，嵌在消息流中。
 * 折叠时显示工具名 + 摘要，展开后显示参数和结果。
 */
export default function ToolCallMessage({ toolCall, mediaScope, motion }: {
  toolCall: NonNullable<ChatMessage['toolCall']>;
  mediaScope?: ToolMediaScope;
  motion?: TradewindMessageMotion;
}) {
  const { t } = useLocale();
  const [expanded, setExpanded] = useState(false);
  const output = useMemo(() => toolOutputSummary(toolCall.result ?? ''), [toolCall.result]);
  const fileEdit = parseFileEdit(toolCall);

  if (fileEdit) {
    return <FileDiffCard toolCall={toolCall} edit={fileEdit} motion={motion} />;
  }

  const summary = output.lines > 1
    ? t('tradewind.chat.tools.lines', { count: output.lines })
    : (output.preview || t('tradewind.chat.tools.noOutput'));

  const resultPart = `${motion?.['data-tw-stream-part'] ?? 'tool'}/result`;
  return (
    <div className="tw-chat-row tw-chat-row--assistant" {...motion}>
      <div className="tw-chat-avatar tw-chat-avatar--tool">🔧</div>
      <div className="tw-chat-bubble" style={{ padding: 0, overflow: 'hidden' }}>
        <button
          className="tw-tool-card__header"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
        >
          <span className={`tw-tool-card__arrow${expanded ? ' tw-tool-card__arrow--open' : ''}`}>▶</span>
          <span className="tw-tool-card__name">{toolCall.toolName}</span>
          {toolCall.status === 'pending' && <StreamGlyph kind="tool" tool={toolCall.toolName} />}
          {!expanded && toolCall.result && (
            <span className="tw-tool-card__summary" data-tw-stream-part={resultPart}>{summary}</span>
          )}
        </button>
        {mediaScope && !!toolCall.toolImages?.length && <ToolResultImages images={toolCall.toolImages} scope={mediaScope} />}
        {expanded && (
          <div className="tw-tool-card__body">
            {toolCall.params && Object.keys(toolCall.params).length > 0 && (
              <div>
                <div className="tw-tool-card__section-label">{t('tradewind.chat.tools.params')}</div>
                <pre className="tw-tool-card__pre">
                  <BoundedText text={(JSON.stringify(toolCall.params, null, 2)) ?? ''} />
                </pre>
              </div>
            )}
            {toolCall.result && (
              <div data-tw-stream-part={resultPart}>
                <div className="tw-tool-card__section-label">
                  {t('tradewind.chat.tools.result')}{toolCall.durationMs ? ` (${toolCall.durationMs}ms)` : ''} {toolCall.status === 'error' ? '✗' : '✓'}
                </div>
                <pre className="tw-tool-card__pre">
                  <BoundedText text={(toolCall.result) ?? ''} />
                </pre>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
