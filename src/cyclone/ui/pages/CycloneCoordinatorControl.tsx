import { useEffect, useId, useRef, useState } from 'react';
import { readFeatureCoordinatorSettings, type FeatureCoordinatorSettings } from '../../../api/delegation-settings';
import { FeatureCoordinatorModelForm } from '../../../components/capabilities/FeatureCoordinatorModelForm';
import { useLocale } from '../../../i18n/LocaleContext';
import { getAllModels, type ModelOption } from '../../../llm';
import './cyclone-coordinator-control.css';

export function CycloneCoordinatorControl() {
  const { t } = useLocale();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [binding, setBinding] = useState<FeatureCoordinatorSettings>();
  const [panel, setPanel] = useState<{ binding: FeatureCoordinatorSettings; models: ModelOption[] }>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const settings = await readFeatureCoordinatorSettings(controller.signal);
        if (controller.signal.aborted) return;
        const cyclone = settings.find(item => item.feature === 'cyclone');
        if (!cyclone) throw new Error(t('cyclone.coordinator.unavailableDetail'));
        setBinding(cyclone);
        setError('');
        if (open) {
          try {
            const models = await getAllModels();
            if (!controller.signal.aborted) setPanel({ binding: cyclone, models });
          } catch (failure) {
            if (!controller.signal.aborted) setError(errorMessage(failure));
          }
        }
      } catch (failure) {
        if (!controller.signal.aborted) {
          setBinding(undefined);
          setError(errorMessage(failure));
        }
      }
    }
    void load();
    const refreshVisible = () => { if (!document.hidden) setReload(value => value + 1); };
    if (!open) {
      window.addEventListener('focus', refreshVisible);
      document.addEventListener('visibilitychange', refreshVisible);
    }
    return () => {
      controller.abort();
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [open, reload, t]);

  const status = binding?.availability ?? (error ? 'unavailable' : 'loading');
  const statusLabel = t(`cyclone.coordinator.status.${status}`);
  return <>
    <button type="button" className="cyclone-coordinator-entry" title={binding?.modelKey ?? undefined}
      aria-haspopup="dialog" onClick={() => {
        setPanel(undefined);
        setError('');
        setOpen(true);
        dialog.current?.showModal();
      }}>
      <span className="cyclone-coordinator-entry__label">{t('cyclone.coordinator.title')}</span>
      {binding?.modelKey && <span className="cyclone-coordinator-entry__model">{binding.modelKey}</span>}
      <span className="cyclone-coordinator-entry__status" data-status={status}>{statusLabel}</span>
    </button>
    <dialog ref={dialog} className="cyclone-coordinator-dialog" aria-labelledby={titleId}
      onClose={() => setOpen(false)} onCancel={event => { if (saving) event.preventDefault(); }}>
      <header className="cyclone-coordinator-dialog__header">
        <h2 id={titleId}>{t('cyclone.coordinator.title')}</h2>
        <button type="button" className="cyclone-coordinator-dialog__close" disabled={saving}
          onClick={() => dialog.current?.close()}>{t('cyclone.coordinator.close')}</button>
      </header>
      <p className="cyclone-coordinator-dialog__description">{t('cyclone.coordinator.description')}</p>
      {open && (error ? <div className="cyclone-coordinator-dialog__error">
        <p role="alert">{error}</p>
        <button type="button" className="cyclone-coordinator-dialog__close" onClick={() => {
          setError('');
          setPanel(undefined);
          setReload(value => value + 1);
        }}>{t('compaction.retry')}</button>
      </div> : panel ? <FeatureCoordinatorModelForm initial={panel.binding} models={panel.models}
        onSavingChange={setSaving} onSaved={next => {
          setBinding(next);
          dialog.current?.close();
        }} /> : <p role="status">{t('common.loading')}</p>)}
    </dialog>
  </>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
