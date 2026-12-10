import { useEffect, useRef, useState } from 'react';
import { useLocale } from '../../i18n/LocaleContext';
import type { MessageKey } from '../../i18n/locale';

interface Props {
  input: string;
  reason?: MessageKey;
  onSelect(command: string): void;
}

/** Command selection prepares the command. The composer executes it on send. */
export function MonsoonCommands({ input, reason, onSelect }: Props) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const typed = input.trim().startsWith('/') && '/compact'.startsWith(input.trim());
  const visible = open || (typed && dismissed !== input);
  const close = () => { setOpen(false); setDismissed(input); };
  useEffect(() => {
    if (!visible) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)
        && !(event.target instanceof HTMLTextAreaElement)) {
        setOpen(false); setDismissed(input);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (root.current?.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true });
        setOpen(false); setDismissed(input);
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [input, visible]);
  return <div ref={root} className="monsoon-commands">
    <button type="button" ref={trigger} className="monsoon-command-trigger monsoon-model-control monsoon-model-trigger work-surface work-control" aria-expanded={visible}
      onClick={() => visible ? close() : setOpen(true)}>
      <span aria-hidden="true">/</span> {t('chat.page.commands')}
    </button>
    <div className="monsoon-command-menu monsoon-anchored-menu" hidden={!visible} inert={!visible} role="group" aria-label={t('chat.page.commands')}>
      <button type="button" className="work-control" disabled={!!reason} onClick={() => {
        if (reason) return;
        setOpen(false); setDismissed('/compact'); onSelect('/compact');
      }}>
        <code>/compact</code><span>{t('chat.page.commandCompact')}</span>
      </button>
      {reason && <p>{t(reason)}</p>}
    </div>
  </div>;
}
