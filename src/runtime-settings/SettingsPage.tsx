import { useLocale } from '../i18n/LocaleContext';
import { useState } from 'react';
import { CompactionSettingsPanel } from './CompactionSettingsPanel';
import { MemoryRecallSettingsPanel } from './MemoryRecallSettingsPanel';
import { DelegationSettingsPanel } from './DelegationSettingsPanel';
import { DelegationSettingsHelp } from './DelegationSettingsHelp';
import './settings-page.css';

const delegationIcon = 'M7 12h5m0 0V6h5m-5 6v6h5M3 10h4v4H3zm14-6h4v4h-4zm0 12h4v4h-4z';
const categories = [
  { id: 'recall', title: 'recall.title', hint: 'recall.categoryHint', icon: 'M12 4v16M8 5a3 3 0 0 0-5 3 4 4 0 0 0 0 7 3 3 0 0 0 5 4M16 5a3 3 0 0 1 5 3 4 4 0 0 1 0 7 3 3 0 0 1-5 4' },
  { id: 'compaction', title: 'compaction.title', hint: 'recall.compactionCategoryHint', icon: 'M4 5h16M7 9h10M7 15h10M4 19h16M10 11l2 2 2-2' },
  { id: 'delegation', title: 'delegation.settings.title', hint: 'delegation.settings.categoryHint', icon: delegationIcon },
] as const;

export default function RuntimeSettingsPage() {
  const { t } = useLocale();
  const [selected, setSelected] = useState<typeof categories[number]['id']>('recall');
  return <div className="runtime-settings-page">
    <div className="runtime-settings-workspace">
    <nav className="runtime-settings-navigator glass-panel-backing glass-secondary-rail" aria-label={t('recall.settingsCategories')}>
      <div data-workspace-caption className="runtime-settings-navigator__title">{t('nav.settings')}</div>
      {categories.map(item => <button type="button" key={item.id}
        aria-current={selected === item.id ? 'page' : undefined} onClick={() => setSelected(item.id)}>
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d={item.icon} />
        </svg>
        <span><strong>{t(item.title)}</strong><small>{t(item.hint)}</small></span>
      </button>)}
    </nav>
    <div className="runtime-settings-detail">
    <section className="runtime-settings-section glass-panel-backing" aria-labelledby="memory-recall-settings-title" hidden={selected !== 'recall'}>
      <header className="runtime-settings-section__header">
        <div className="runtime-settings-section__identity">
          <span className="runtime-settings-section__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 4v16M8 5a3 3 0 0 0-5 3 4 4 0 0 0 0 7 3 3 0 0 0 5 4M16 5a3 3 0 0 1 5 3 4 4 0 0 1 0 7 3 3 0 0 1-5 4M5 10h3m8 4h3" />
            </svg>
          </span>
          <div><h2 id="memory-recall-settings-title">{t('recall.title')}</h2><p>{t('recall.description')}</p></div>
        </div>
      </header>
      <MemoryRecallSettingsPanel />
    </section>
    <section className="runtime-settings-section glass-panel-backing" aria-labelledby="compaction-settings-title" hidden={selected !== 'compaction'}>
      <header className="runtime-settings-section__header">
        <div className="runtime-settings-section__identity">
          <span className="runtime-settings-section__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 5h16M7 9h10M7 15h10M4 19h16M10 11l2 2 2-2" />
            </svg>
          </span>
          <div><h2 id="compaction-settings-title">{t('compaction.title')}</h2>
            <p>{t('compaction.description')}</p></div>
        </div>
        <span className="runtime-settings-section__scope">{t('compaction.scope')}</span>
      </header>
      <CompactionSettingsPanel />
    </section>
    {selected === 'delegation' && <section className="runtime-settings-section glass-panel-backing" aria-labelledby="delegation-settings-title">
      <header className="runtime-settings-section__header runtime-settings-section__header--delegation">
        <div className="runtime-settings-section__identity">
          <span className="runtime-settings-section__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
              <path d={delegationIcon} />
            </svg>
          </span>
          <div><h2 id="delegation-settings-title">{t('delegation.settings.title')}</h2><p>{t('delegation.settings.description')}</p></div>
        </div>
        <DelegationSettingsHelp />
      </header>
      <DelegationSettingsPanel />
    </section>}
    </div></div>
  </div>;
}
