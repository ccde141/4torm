import type { ChatMessage } from '../../types';
import { HumanMemoryGroup } from './MemoryRecallPreview';
import type { MemoryReference } from './memory-references';
import { formatTimestamp } from '../../utils/time';
import { useLocale } from '../../i18n/LocaleContext';
import { humanInputStatus, summarizeSkippedInputNotice, type HumanInputActivity,
  type SkippedInputNotice as Notice } from './human-input-presentation';
import { HumanInputRecovery } from './PendingHumanInput';
import type { PendingInput } from '../../engine/chat/input-outbox';

function SkippedNotice({ notice }: { notice: Notice }) {
  return <div className="chat__human-input-skipped">
    {notice.prefix}<strong className="chat__human-input-skipped-names">{notice.names}</strong>{notice.reason}
  </div>;
}

export default function HumanInputList({ message, pending = [], isWorking, onCheck, activity, memories, inputId, inline = false, onDelete }: {
  message: ChatMessage;
  inputId?: string;
  inline?: boolean;
  onDelete?: (id: string) => void;
  pending?: readonly PendingInput[];
  isWorking?: (id: string) => boolean;
  onCheck?: (entry: PendingInput) => void;
  activity?: HumanInputActivity;
  memories?: ReadonlyMap<string, MemoryReference[]>;
}) {
  const { locale, t } = useLocale();
  const english = locale === 'en-US';
  const inputs = (message.humanInputs ?? []).filter(input => inputId ? input.id === inputId : !inline
    || !message.activitySequence?.some(item => item.kind === 'human-input' && item.inputId === input.id));
  if (!inputs.length && (inputId || !message.inputRecoveryError)) return null;
  const legacyInputId = message.humanInputs?.at(-1)?.id;
  return <section className="chat__human-inputs" aria-label={english ? 'Human steering' : '人类插话'}>
    {inputs.map(input => {
      const skipped = (message.inputSkipped ?? []).flatMap(entry => typeof entry === 'string'
        ? input.id === legacyInputId ? [entry] : []
        : input.id === entry.inputId ? [entry.tool] : []);
      const skippedNotice = summarizeSkippedInputNotice(skipped, locale);
      return <HumanMemoryGroup key={input.id} sources={memories?.get(input.id)} messageId={input.id}>
        <article className="chat__message chat__message--user chat__message--steering">
          <div className="chat__avatar">{english ? 'You' : '你'}</div>
          <div className="chat__bubble">
            <div className="md-bubble">{input.content}</div>
            {input.state !== 'included' && <div className={`chat__human-input-status chat__human-input-status--${input.state}`} role="status">
              {humanInputStatus(input.state, input.runId, locale, activity)}
            </div>}
            <div className="chat__timestamp">{formatTimestamp(input.receivedAt)}</div>
            {onDelete && !isWorking?.(input.id) && <div className="chat__bubble-actions">
              <button type="button" className="chat__msg-action-btn chat__msg-action-btn--danger"
                title={t('common.delete')} aria-label={t('chat.deleteMessage')} onClick={() => onDelete(input.id)}>🗑</button>
            </div>}
            {input.state !== 'included' && onCheck && pending.filter(entry => entry.input.id === input.id
              && entry.input.runId === input.runId).map(entry => <HumanInputRecovery key={entry.input.id}
                pending={entry} busy={isWorking?.(entry.input.id) ?? false} english={english}
                onCheck={() => onCheck(entry)} />)}
            {skippedNotice && <SkippedNotice notice={skippedNotice} />}
          </div>
        </article>
      </HumanMemoryGroup>;
    })}
    {!inputId && message.inputRecoveryError && <div className="chat__human-input-notice chat__human-input-error" role="alert">{english ? 'Input recovery failed; saved history is unchanged.' : '插话恢复失败，原有历史已保留。'} {message.inputRecoveryError}</div>}
  </section>;
}
