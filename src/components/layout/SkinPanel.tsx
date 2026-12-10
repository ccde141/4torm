import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  DEFAULT_BACKGROUND,
  getSkinConfig,
  patchTexture,
  saveSkinConfig,
  setPrimarySurface,
  subscribeSkin,
  type PrimarySurfaceMode,
} from '../../store/skin';
import { DEFAULT_GRID_OPACITY, DEFAULT_SKIN, DEFAULT_TEXTURE } from '../../store/skin-config';
import { getSkinBackgroundMode } from '../../store/skin-surface';
import SkinCustomTextureControl from './SkinCustomTextureControl';
import BackgroundVideoControl from './BackgroundVideoControl';
import BackgroundSection from './BackgroundSection';
import BadgeSection from './BadgeSection';
import { useLocale } from '../../i18n/LocaleContext';
import '../../styles/components/skin-panel.css';
import '../../styles/components/skin-texture.css';

const accents = [
  ['fog', '#DCE6F4'], ['monsoon', '#5EEAD4'], ['sky', '#60A5FA'], ['amber', '#F59E0B'], ['white', '#FFFFFF'],
] as const;
const backgroundModes: readonly PrimarySurfaceMode[] = ['atmosphere', 'image', 'video'];

interface SkinPanelProps {
  onClose: () => void;
  triggerRef?: RefObject<HTMLElement | null>;
}

export default function SkinPanel({ onClose, triggerRef }: SkinPanelProps) {
  const { t } = useLocale();
  const [config, setConfig] = useState(getSkinConfig);
  const panelRef = useRef<HTMLDivElement>(null);
  const title = useId();
  const backdrop = getSkinBackgroundMode(config.texture);
  const clearRails = Math.round((config.atmosphereLineOpacity ?? 1) * 100);
  const hasGrid = config.texture?.layers.includes('grid') ?? false;
  const gridStrength = Math.round((config.texture?.gridOpacity ?? DEFAULT_GRID_OPACITY) * 100);

  useEffect(() => subscribeSkin(setConfig), []);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const trigger = triggerRef?.current;
    if (!panel || !trigger) return;
    function position() {
      if (!panel || !trigger) return;
      const anchor = trigger.getBoundingClientRect();
      panel.style.setProperty('--skin-panel-top', `${anchor.bottom + 8}px`);
      panel.style.right = `${Math.max(10, Math.min(window.innerWidth - anchor.right, window.innerWidth - panel.offsetWidth - 10))}px`;
    }
    position();
    panel.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [triggerRef]);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (!(event.target instanceof Node) || panelRef.current?.contains(event.target)
        || triggerRef?.current?.contains(event.target)) return;
      if (event.target instanceof Element && event.target.closest('[data-confirm-overlay]')) return;
      onClose();
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[data-confirm-overlay]')) return;
      onClose();
      triggerRef?.current?.focus();
    }
    document.addEventListener('mousedown', handleClickOutside, true);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside, true);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [onClose, triggerRef]);

  function reset() {
    const current = getSkinConfig();
    const texture = current.texture ?? DEFAULT_TEXTURE;
    const hasCustomImage = !!texture.customImage && texture.customImage !== DEFAULT_TEXTURE.customImage;
    setConfig(saveSkinConfig({
      primaryColor: DEFAULT_SKIN.primaryColor,
      atmosphereLineOpacity: DEFAULT_SKIN.atmosphereLineOpacity,
      background: { ...(current.background ?? DEFAULT_BACKGROUND), type: 'none' },
      texture: hasCustomImage || texture.video?.id
        ? { ...texture, layers: texture.layers.filter(layer => layer !== 'grid'), gridOpacity: undefined } : DEFAULT_TEXTURE,
    }));
  }

  return createPortal(
    <div className="skin-panel glass-panel-backing" ref={panelRef} role="dialog" aria-labelledby={title} tabIndex={-1}>
      <div className="skin-panel__header">
        <h2 className="skin-panel__title" id={title}>{t('skin.title')}</h2>
        <button type="button" className="skin-panel__reset" onClick={reset}>{t('skin.reset')}</button>
      </div>
      <div className="skin-panel__body">
        <section className="skin-panel__group">
          <h3 className="skin-panel__label-text">{t('skin.accent')}</h3>
          <div className="skin-panel__color-row">
            <div className="skin-panel__swatches" role="group" aria-label={t('skin.accent')}>
              {accents.map(([name, color]) => <button key={name} type="button" className="skin-panel__swatch"
                title={t(`skin.accent.${name}`)} aria-label={t(`skin.accent.${name}`)}
                aria-pressed={config.primaryColor.toUpperCase() === color}
                onClick={() => setConfig(saveSkinConfig({ primaryColor: color }))}>
                <span style={{ backgroundColor: color }} />
              </button>)}
            </div>
            <label className="skin-panel__custom-color" title={t('skin.accent.custom')}>
              <input type="color" className="skin-panel__color-input" aria-label={t('skin.accent.custom')}
                value={config.primaryColor} onChange={event => setConfig(saveSkinConfig({ primaryColor: event.target.value }))} />
              <span className="skin-panel__color-value">{config.primaryColor.toUpperCase()}</span>
            </label>
          </div>
        </section>
        <section className="skin-panel__group">
          <h3 className="skin-panel__label-text">{t('skin.background')}</h3>
          <div className="skin-panel__texture-row" role="group" aria-label={t('skin.background')}>
            {backgroundModes.map(mode => <button key={mode} type="button" className="skin-panel__texture-btn"
              aria-pressed={backdrop === mode} onClick={() => setConfig(setPrimarySurface(mode))}>{t(`skin.background.${mode}`)}</button>)}
          </div>
          <div className="skin-panel__surface-card" key={backdrop} data-surface={backdrop}>
            {backdrop === 'image' ? <SkinCustomTextureControl config={config} onApply={setConfig} />
              : backdrop === 'video' ? <BackgroundVideoControl config={config} onApply={setConfig} />
                : (config.background?.type ?? 'none') === 'none' ? <>
                  <label className="skin-panel__slider-row" htmlFor="atmosphere-line-opacity">
                    <span className="skin-panel__slider-label">{t('skin.background.railClarity')}
                      <span className="skin-panel__slider-value">{clearRails}%</span>
                    </span>
                    <input id="atmosphere-line-opacity" className="skin-panel__slider" type="range" min="0" max="200" step="5"
                      value={clearRails} aria-label={t('skin.background.railClarity')} aria-describedby="atmosphere-line-opacity-hint"
                      onChange={event => setConfig(saveSkinConfig({ atmosphereLineOpacity: Number(event.target.value) / 100 }))} />
                  </label>
                  <p id="atmosphere-line-opacity-hint" className="skin-panel__rail-hint">{t('skin.background.railHint')}</p>
                </> : <p className="skin-panel__rail-hint">{t('skin.background.railReplaced')}</p>}
          </div>
        </section>
        <section className="skin-panel__group">
          <h3 className="skin-panel__label-text">{t('skin.overlays')}</h3>
          <label className="skin-panel__switch-row">
            <span>{t('skin.overlays.grid')}</span>
            <input className="skin-panel__switch" type="checkbox" role="switch" checked={hasGrid}
              onChange={event => {
                const layers = (getSkinConfig().texture ?? DEFAULT_TEXTURE).layers.filter(layer => layer !== 'grid');
                setConfig(patchTexture({ layers: event.target.checked ? [...layers, 'grid'] : layers }));
              }} />
          </label>
          {hasGrid && <label className="skin-panel__slider-row skin-panel__grid-strength">
            <span className="skin-panel__slider-label">{t('skin.overlays.gridStrength')}
              <span className="skin-panel__slider-value" aria-hidden="true">{gridStrength}%</span>
            </span>
            <input className="skin-panel__slider" type="range" min="0" max="100" step="1" value={gridStrength}
              aria-valuetext={`${gridStrength}%`}
              onChange={event => setConfig(patchTexture({ gridOpacity: Number(event.target.value) / 100 }))} />
          </label>}
          <BackgroundSection config={config} onApply={setConfig} />
        </section>
        <BadgeSection config={config} onApply={setConfig} />
      </div>
    </div>, document.body,
  );
}
