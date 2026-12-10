import type { RefObject } from 'react';
import { CycloneComposerFields } from './CycloneComposerFields';
import CycloneStreamFeedback from './CycloneStreamFeedback';
import QueuedChips, { MAX_QUEUE } from '../../../components/chat/QueuedChips';
import { useLocale } from '../../../i18n/LocaleContext';

export default function RoomComposer({ inputRef, input, streaming, phase, queue,
  onInput, onSend, onCommand, onStop, onRemoveQueued, disabled = false }: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  input: string;
  streaming: boolean;
  disabled?: boolean;
  phase?: string;
  queue: string[];
  onInput: (value: string) => void;
  onSend: () => void;
  onCommand: (value: string) => void;
  onStop: () => void;
  onRemoveQueued: (index: number) => void;
}) {
  const { t } = useLocale();

  return (
    <div className="chat__input-area cyclone-composer conversation-composer-surface">
      <CycloneStreamFeedback label={streaming || disabled ? phase : undefined} floating />
      <QueuedChips items={queue} onRemove={onRemoveQueued} />
      <CycloneComposerFields inputRef={inputRef} input={input} onInput={onInput} onSend={onSend} onCommand={onCommand} busy={streaming || disabled} room
          placeholder={streaming ? t('cyclone.composer.streamingPlaceholder') : t('cyclone.composer.placeholder')}
          label={t('cyclone.composer.label')}>
        {submit => <>
        <button className="chat__send-btn" onClick={submit}
          disabled={disabled || !input.trim() || (streaming && queue.length >= MAX_QUEUE)}
          title={streaming ? queue.length >= MAX_QUEUE ? t('cyclone.composer.queueFull') : t('cyclone.composer.enqueue') : t('cyclone.composer.send')}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>
        </button>
        {streaming && (
          <button className="chat__stop-btn" onClick={onStop} title={t('cyclone.composer.stop')}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1" /></svg>
          </button>
        )}
        </>}
      </CycloneComposerFields>
    </div>
  );
}
