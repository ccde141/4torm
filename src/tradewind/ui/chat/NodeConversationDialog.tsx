import { CloseIcon } from '../CloseIcon';
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocale } from '../../../i18n/LocaleContext';

export function NodeConversationDialog({ title, actions, onClose, children, className = '', closeLabel }: {
  title: string;
  actions?: ReactNode;
  className?: string;
  closeLabel?: string;
  onClose(): void;
  children: ReactNode;
}) {
  const { t } = useLocale();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingId = useId();

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  async function dismiss() {
    const dialog = dialogRef.current;
    if (!dialog?.open || dialog.hasAttribute('data-closing')) return;
    dialog.setAttribute('data-closing', '');
    dialog.inert = true;
    // Let the scrim and dialog settle before releasing the modal and restoring its trigger's focus.
    const fade = dialog.getAnimations().find(animation =>
      'transitionProperty' in animation && animation.transitionProperty === 'opacity');
    if (fade) await fade.finished.catch(() => undefined);
    if (dialogRef.current !== dialog) return;
    dialog.close();
    onClose();
  }

  return createPortal(<dialog ref={dialogRef} className={`tw-node-conversation glass-chat-panel ${className}`} aria-labelledby={headingId}
    onCancel={event => { event.preventDefault(); void dismiss(); }}>
    <header className="tw-node-conversation__header">
      <h2 id={headingId} className="tw-node-conversation__title" title={title}>{title}</h2>
      <div className="tw-node-conversation__actions">
        {actions}
        <button type="button" className="tw-close-control tw-node-conversation__close work-control" onClick={() => void dismiss()}
          aria-label={closeLabel ?? t('tradewind.chat.close')}><CloseIcon /></button>
      </div>
    </header>
    {children}
  </dialog>, document.body);
}
