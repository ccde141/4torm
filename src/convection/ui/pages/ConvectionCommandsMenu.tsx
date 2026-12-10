import { useLocale } from '../../../i18n/LocaleContext';
import { ConvectionPopover } from './ConvectionPopover';

interface Props {
  open: boolean;
  typed: boolean;
  blocked: boolean;
  onOpenChange(value: boolean): void;
  onCompact(): void;
  onReset(): void;
}
export function ConvectionCommandsMenu({ open, typed, blocked, onOpenChange, onCompact, onReset }: Props) {
  const { t } = useLocale();
  return <ConvectionPopover above open={open && !blocked} onOpenChange={onOpenChange} typing={typed}
    label={t('convection.commands.title')} disabled={blocked} trigger={<>/ {t('convection.commands.title')}</>}>
    <div className="conv-commands">
      <button type="button" className="work-control" onClick={() => { onOpenChange(false); onCompact(); }}>
        <code>/compact</code>{t('convection.commands.compact')}
      </button>
      <button type="button" className="work-control" onClick={() => { onOpenChange(false); onReset(); }}>
        <code>/reset</code>{t('convection.commands.reset')}
      </button>
    </div>
  </ConvectionPopover>;
}
