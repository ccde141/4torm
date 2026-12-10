import { useLocale } from '../../i18n/LocaleContext';

export default function ComposerDraftLabel() {
  const { t } = useLocale();
  return <span className="composer-draft-label">{t('common.composerDraft')}</span>;
}
