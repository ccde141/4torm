/**
 * 原生思考流展示块。
 *
 * 显示模型的原生 reasoning 通道（reasoning_content/reasoning/thinking），
 * 与正文物理分开。无原生思考的模型 reasoningContent 为空 → 不渲染。
 *
 * 常规模式随流式状态决定默认展开，预览模式默认限高可见。调用方可覆盖默认展开态。
 */

import { Fragment, useId, useState } from 'react';
import { useLocale } from '../../i18n/LocaleContext';
import { reasoningSegments } from '../../engine/chat/stream-retention';
import BoundedText from '../../engine/text-display/BoundedText';
import { TextLeaf } from '../../engine/text-display/TextLeaf';
import { needsTextPaging } from '../../engine/text-display/text-pages';
import { useProcessFade } from './useProcessFade';
import { FoldBody } from '../common/ControlPrimitives';
import { StreamCaret, StreamGlyph } from '../common/StreamGlyph';
import './turn-process.css';
import './reasoning-preview.css';
import './process-scroll.css';

interface Props {
  reasoning: string;
  breaks?: number[];
  /** 是否正在流式输出（决定光标 + 默认展开态） */
  isStreaming: boolean;
  /**
   * 覆盖默认展开态。不传时，常规模式随流式状态，预览模式展开。
   */
  defaultOpen?: boolean;
  /** Show a scrollable preview with separate visibility and height controls. */
  preview?: boolean;
  /** Project the actual scroll offsets for previews with position-based edge masks. */
  trackEdgeDistance?: boolean;
}

export default function ReasoningBlock({ reasoning, isStreaming, defaultOpen, breaks, preview = false, trackEdgeDistance }: Props) {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const [expanded, setExpanded] = useState(false);
  const { t, locale } = useLocale();
  const id = useId();
  const open = manualOpen ?? defaultOpen ?? (preview || isStreaming);
  const { viewport, content } = useProcessFade(!!reasoning && preview && open, expanded, preview && isStreaming, trackEdgeDistance);
  if (!reasoning) return null;

  const heightLabel = expanded ? (locale === 'en-US' ? 'Limit height' : '限高预览')
    : (locale === 'en-US' ? 'Full height' : '完整高度');
  const cursor = isStreaming && <StreamCaret />;

  return (
    <div className={`reasoning-block${open ? ' reasoning-block--open' : ''}${preview ? ' reasoning-block--preview' : ''}`}>
      <div className={preview ? 'reasoning-block__toolbar' : undefined}>
      <button
        type="button"
        className="reasoning-block__header"
        onClick={() => setManualOpen(!open)}
        aria-expanded={open}
        aria-controls={id}
      >
        <span className="reasoning-block__arrow" aria-hidden="true">▶</span>
        <span className="reasoning-block__label">
          {isStreaming ? t('chat.reasoning.active') : t('chat.reasoning.done')}
        </span>
        <span className={`reasoning-block__icon${isStreaming ? ' reasoning-block__spinner' : ''}`}>
          <StreamGlyph kind="reasoning" active={isStreaming} />
        </span>
      </button>
      {preview && open && <button type="button" className="reasoning-block__height-control"
        aria-controls={id} aria-pressed={expanded} onClick={() => {
          setManualOpen(true);
          setExpanded(value => !value);
        }}>{heightLabel}</button>}
      </div>
      <FoldBody id={id} open={open} keepMounted={preview}>
        <div ref={preview ? viewport : undefined}
          className={`reasoning-block__body${preview ? ' reasoning-block__preview-body' : ''}${preview && expanded ? ' is-expanded' : ''}${preview && trackEdgeDistance ? ' process-scroll-edges' : ''}`}
          tabIndex={preview ? 0 : undefined} role={preview ? 'region' : undefined}
          aria-label={preview ? t('chat.reasoning.done') : undefined}>
          <div ref={preview ? content : undefined}>
            {needsTextPaging(reasoning)
              ? <><BoundedText text={reasoning} followTail={isStreaming} />{cursor}</>
              : reasoningSegments(reasoning, breaks).map((text, index, segments) => <Fragment key={index}>
                {index > 0 && <hr className="turn-process-reasoning-divider" />}
                <div className="reasoning-block__segment"><TextLeaf text={text} />{index === segments.length - 1 && cursor}</div>
              </Fragment>)}
          </div>
        </div>
      </FoldBody>
    </div>
  );
}
