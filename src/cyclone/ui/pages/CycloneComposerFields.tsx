import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useLocale } from '../../../i18n/LocaleContext';
import { filePath, isElectron } from '../../../lib/desktop';
import './cyclone-conversation.css';

export function CycloneComposerFields({ inputRef, input, onInput, onSend, onCommand, placeholder, label, busy, room = false, allowFiles = true, children }: {
  inputRef: RefObject<HTMLTextAreaElement | null>; input: string; onInput(value: string): void; onSend(): void;
  onCommand(value: string): void;
  placeholder: string; label: string; busy: boolean; room?: boolean; allowFiles?: boolean;
  children(submit: () => void): ReactNode;
}) {
  const { locale } = useLocale();
  const english = locale === 'en-US';
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [pendingCommand, setPendingCommand] = useState<string | null>(null);
  const value = pendingCommand ?? input;
  const fileHint = !allowFiles ? (english ? 'This assistant cannot read files' : '此助理不支持读取文件')
    : !isElectron ? (english ? 'Select local files in the desktop app' : '请在本地桌面端选择文件')
      : (english ? 'Add local file paths' : '添加本地文件路径');
  useEffect(() => {
    const field = inputRef.current;
    if (!field) return;
    field.style.height = 'auto';
    if (value) field.style.height = `${Math.min(field.scrollHeight, 200)}px`;
    else field.style.removeProperty('height');
  }, [value, inputRef]);
  useEffect(() => {
    const close = () => menu.current?.hidePopover();
    window.addEventListener('resize', close);
    return () => window.removeEventListener('resize', close);
  }, []);
  const commands = [
    ['/compact', english ? 'Archive and retain a summary' : '归档并保留摘要'],
    ['/reset', english ? 'Clear this conversation context' : '清空当前会话上下文'],
    ...(room ? [['/reset all', english ? 'Clear the meeting and participant contexts' : '清空会议与参会者上下文']] : []),
  ];
  const submit = () => {
    if (!pendingCommand) { onSend(); return; }
    if (busy) return;
    setPendingCommand(null);
    onCommand(pendingCommand);
  };
  const cancelCommand = () => {
    setPendingCommand(null);
    inputRef.current?.focus({ preventScroll: true });
  };
  return <>
    {fileError && <div role="alert" className="chat__image-error">{fileError}</div>}
    <input ref={files} type="file" multiple hidden onChange={event => {
      const selected = Array.from(event.target.files ?? []);
      event.target.value = '';
      const paths = selected.map(file => filePath(file));
      if (!paths.length) return;
      if (paths.some(path => !path)) {
        setFileError(english ? 'Local file paths require a local desktop backend.' : '无法取得本地文件路径，请使用连接本机后端的桌面端。');
        return;
      }
      setFileError('');
      onInput(input + (input && !/\s$/.test(input) ? ' ' : '') + paths.map(path => /\s/.test(path) ? `"${path}"` : path).join(' '));
      requestAnimationFrame(() => {
        const field = inputRef.current;
        if (!field) return;
        field.style.height = 'auto'; field.style.height = `${Math.min(field.scrollHeight, 200)}px`; field.focus();
      });
    }} />
    <div className="chat__input-wrapper">
      <textarea ref={inputRef} className="chat__input" value={value} rows={1} aria-label={label} placeholder={placeholder}
        readOnly={pendingCommand !== null} onChange={event => onInput(event.target.value)}
        onKeyDown={event => {
          if (pendingCommand && ['Escape', 'Backspace', 'Delete'].includes(event.key)) {
            event.preventDefault(); event.stopPropagation(); cancelCommand();
          } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault(); submit();
          }
        }} />
    </div>
    <div className="cyclone-composer__toolbar">
      <button type="button" className="cyclone-composer__attach work-control" onClick={() => files.current?.click()}
        disabled={!!pendingCommand || !allowFiles || !isElectron} title={fileHint} aria-label={fileHint}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m21.4 11.6-9.2 9.2a6 6 0 0 1-8.5-8.5l10-10a4 4 0 0 1 5.7 5.7l-10 10a2 2 0 0 1-2.8-2.8l9.2-9.2" />
        </svg>
      </button>
      <button ref={trigger} type="button" className="cyclone-composer__commands work-control"
        popoverTarget={id} aria-haspopup="dialog" aria-expanded={menuOpen} aria-label={english ? 'Conversation commands' : '会话命令'}>
        <span aria-hidden="true">/</span> {english ? 'Conversation commands' : '会话命令'}
      </button>
      <div ref={menu} id={id} popover="auto" role="dialog" aria-label={english ? 'Conversation commands' : '会话命令'}
        className="cyclone-composer__menu" onToggle={event => {
          setMenuOpen(event.newState === 'open');
          if (event.newState !== 'open' || !trigger.current) return;
          const anchor = trigger.current.getBoundingClientRect(), panel = event.currentTarget;
          panel.style.left = `${Math.max(12, Math.min(anchor.left, window.innerWidth - panel.offsetWidth - 12))}px`;
          panel.style.top = `${Math.max(12, anchor.top - panel.offsetHeight - 10)}px`;
        }}>
        {commands.map(([command, description]) => <button key={command} type="button" disabled={busy} onClick={() => {
          menu.current?.hidePopover();
          if (input.trim()) setPendingCommand(command);
          else { setPendingCommand(null); onInput(command); }
          inputRef.current?.focus({ preventScroll: true });
        }}><code>{command}</code><span>{description}</span></button>)}
        {busy && <p>{english ? 'Available after the current work finishes.' : '当前工作结束后可用。'}</p>}
        {!busy && input.trim() && <p>{english ? 'Run a command and keep your draft.' : '执行命令会保留当前草稿。'}</p>}
      </div>
      {pendingCommand && <button type="button" className="cyclone-composer__commands work-control" onClick={cancelCommand}
        title={english ? 'Return to draft (Esc)' : '返回草稿（Esc）'}>
        {english ? 'Return to draft' : '返回草稿'}
      </button>}
      <div className="cyclone-composer__actions">{children(submit)}</div>
    </div>
  </>;
}
