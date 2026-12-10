import { useEffect, useId, useState } from 'react';
import { useLocale } from '../i18n/LocaleContext';
import { readFeatureCoordinatorSettings, type FeatureCoordinatorSettings } from '../api/delegation-settings';
import { getAllModels, type ModelOption } from '../llm';
import { FeatureCoordinatorModelForm } from '../components/capabilities/FeatureCoordinatorModelForm';
import './compaction-settings.css';
import './delegation-settings.css';

const coordinatorLabels = {
  cyclone: {
    title: 'delegation.settings.cycloneTitle', description: 'delegation.settings.cycloneDescription',
    icon: 'M3 21V7l6-4 6 4v14M15 11h6v10M2 21h20M6 10h1m4 0h1m-6 4h1m4 0h1m-4 7v-3h2v3m8-6h1m-1 3h1',
  },
  tradewind: {
    title: 'delegation.settings.tradewindTitle', description: 'delegation.settings.tradewindDescription',
    icon: 'M7 6h6a4 4 0 0 1 4 4v6m-10 2h8M3 4h4v4H3zm0 12h4v4H3zm12 0h4v4h-4z',
  },
} as const;

export function DelegationSettingsPanel() {
  const { t } = useLocale();
  const [data, setData] = useState<{ targets: FeatureCoordinatorSettings[]; models: ModelOption[] }>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const loader = new AbortController();
    void Promise.all([readFeatureCoordinatorSettings(loader.signal), getAllModels()])
      .then(([targets, models]) => {
        if (!loader.signal.aborted) setData({ targets, models });
      }).catch(failure => {
        if (!loader.signal.aborted) setError((failure as Error).message);
      });
    return () => loader.abort();
  }, [reload]);

  if (!data) return <div className="compaction-settings__loading">
    <p role={error ? 'alert' : 'status'}>{error || t('common.loading')}</p>
    {error && <button type="button" className="compaction-settings__button" onClick={() => {
      setError(''); setReload(value => value + 1);
    }}>{t('compaction.retry')}</button>}
  </div>;
  if (!data.targets.length) return <p className="compaction-settings__loading">{t('delegation.settings.empty')}</p>;
  return <div className="delegation-settings__grid">
    {data.targets.map(target => <CoordinatorCard key={target.feature} target={target} models={data.models} />)}
  </div>;
}

function CoordinatorCard({ target, models }: { target: FeatureCoordinatorSettings; models: ModelOption[] }) {
  const { t } = useLocale();
  const titleId = useId();
  const feature = target.feature;
  const labels = feature === 'cyclone' || feature === 'tradewind' ? coordinatorLabels[feature] : undefined;
  return <section className="delegation-settings__card compaction-settings__group glass-panel-backing" aria-labelledby={titleId}>
    <header className="delegation-settings__card-heading">
      {labels && <span className="delegation-settings__card-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d={labels.icon} />
        </svg>
      </span>}
      <div>
        <h3 id={titleId}>{labels ? t(labels.title) : target.title}</h3>
        {labels && <p>{t(labels.description)}</p>}
      </div>
    </header>
    <FeatureCoordinatorModelForm initial={target} models={models} inheritedLabel={t('delegation.settings.inheritModel')} />
  </section>;
}
