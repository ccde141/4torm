import { useEffect, useLayoutEffect, useRef } from 'react';
import { mountUnifiedAtmosphere, type AtmosphereScene, type MorphHandle } from './unified-atmosphere-engine';
import './default-atmosphere.css';

type Props = { scene: AtmosphereScene; lineOpacity?: number };

export default function DefaultAtmosphere({ scene, lineOpacity = 1 }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<MorphHandle | null>(null);
  const initialScene = useRef(scene);

  useLayoutEffect(() => {
    if (!canvas.current) return;
    const instance = mountUnifiedAtmosphere(canvas.current, {
      scene: initialScene.current, durationMs: 1550, braking: 1.15, impact: 0.28,
    });
    engine.current = instance;
    return () => {
      instance.destroy();
      if (engine.current === instance) engine.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const pane = document.querySelector<HTMLElement>('[data-atmosphere-region="convection"]');
    if (!pane || scene !== 'convection') return;
    const measure = () => {
      const bounds = pane.getBoundingClientRect();
      const field = canvas.current?.getBoundingClientRect();
      if (!field?.width || !bounds.width) return;
      engine.current?.setOptions({ convectionRegion: {
        left: (bounds.left - field.left) / field.width, width: bounds.width / field.width,
      } });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [scene]);

  useLayoutEffect(() => { engine.current?.setScene(scene); }, [scene]);
  useLayoutEffect(() => { engine.current?.setOptions({ lineOpacity }); }, [lineOpacity]);

  useEffect(() => {
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const isEditorTarget = (target: EventTarget | null) =>
      target instanceof HTMLElement && (target.tagName === 'TEXTAREA' || target.isContentEditable
        || (target.tagName === 'INPUT' && (target as HTMLInputElement).type === 'text'));
    const onFocusIn = (event: FocusEvent) => {
      if (!isEditorTarget(event.target)) return;
      if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; }
      engine.current?.setOptions({ reading: true });
    };
    const onFocusOut = (event: FocusEvent) => {
      if (!isEditorTarget(event.target)) return;
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => engine.current?.setOptions({ reading: false }), 1200);
    };
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    return () => {
      if (settleTimer) clearTimeout(settleTimer);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
    };
  }, []);

  return <div className="default-atmosphere" data-scene={scene} aria-hidden="true">
    <canvas ref={canvas} data-static-on-reduced-motion="" data-line-opacity={lineOpacity} />
  </div>;
}
