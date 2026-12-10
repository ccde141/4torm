import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { FeatureCoordinatorSettings } from '../../../api/delegation-settings';
import { FeatureCoordinatorModelForm } from '../../../components/capabilities/FeatureCoordinatorModelForm';
import { useLocale } from '../../../i18n/LocaleContext';
import { getAllModels } from '../../../llm';
import { OverviewFeedback } from './OverviewFeedback';
import { useOverviewQuery } from './useOverviewQuery';

export function CoordinatorModelDialog({ binding, onClose, onSaved }: {
  binding: FeatureCoordinatorSettings;
  onClose(): void;
  onSaved(value: FeatureCoordinatorSettings): void;
}) {
  const { t } = useLocale();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const models = useOverviewQuery('options', getAllModels);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return <dialog ref={dialogRef} className="tw-overview__model-dialog" aria-labelledby={titleId}
    aria-describedby={`${titleId}-description`}
    onClose={event => { if (!event.currentTarget.open) onClose(); }}
    onCancel={event => { if (saving) event.preventDefault(); }}>
    <header>
      <h2 id={titleId}>{t('tradewind.overview.modelSetting')}</h2>
      <button type="button" className="tw-overview__model-close" disabled={saving}
        onClick={() => dialogRef.current?.close()}>{t('tradewind.overview.close')}</button>
    </header>
    <p id={`${titleId}-description`} className="tw-overview__model-description">
      {t('tradewind.overview.modelDescription')}
    </p>
    <OverviewFeedback {...models} />
    {models.data && <FeatureCoordinatorModelForm initial={binding} models={models.data}
      inheritedLabel={t('tradewind.overview.inheritedModel')} onSavingChange={setSaving}
      onSaved={value => { onSaved(value); dialogRef.current?.close(); }} />}
  </dialog>;
}
