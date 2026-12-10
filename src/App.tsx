import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import Sidebar from './components/layout/Sidebar';
import Header from './components/layout/Header';
import ErrorBoundary from './components/layout/ErrorBoundary';
import { ConfirmProvider } from './components/common/ConfirmDialog';
import './styles/components/confirm-dialog.css';
import { loadedWorkspacePage, preloadWorkspacePage, scheduleIdleWorkspacePreloads } from './components/layout/WorkspacePages';
import ContourBackground from './components/layout/ContourBackground';
import WindBackground from './components/layout/WindBackground';
import VideoBackground from './components/layout/VideoBackground';
import DefaultAtmosphere from './components/layout/DefaultAtmosphere';
import { hasSkinWallpaper } from './store/skin-surface';
import { BackdropSourceContext } from './components/layout/BackdropFadeEdges';
import type { AtmosphereScene } from './components/layout/unified-atmosphere-engine';
import { getSkinConfig, loadSkinConfig, subscribeSkin, type SkinConfig } from './store/skin';
import { freezeBackground } from './components/layout/bgFreeze';
import { settleWorkspaceMounts } from './components/layout/workspace-local-motion';
import { prepareWorkspaceDeparture } from './components/layout/workspace-departure';
import { useLocale } from './i18n/LocaleContext';
import type { MessageKey } from './i18n/locale';
import './styles/index.css';
import './components/layout/app-surfaces.css';
import './components/layout/workspace-transition.css';

const PAGE_TITLES: Record<string, { title: MessageKey; subtitle: MessageKey }> = {
  agent:      { title: 'page.agent.title', subtitle: 'page.agent.subtitle' },
  chat:       { title: 'page.chat.title', subtitle: 'page.chat.subtitle' },
  tools:      { title: 'page.tools.title', subtitle: 'page.tools.subtitle' },
  skills:     { title: 'page.skills.title', subtitle: 'page.skills.subtitle' },
  convection: { title: 'page.convection.title', subtitle: 'page.convection.subtitle' },
  cyclone:    { title: 'page.cyclone.title', subtitle: 'page.cyclone.subtitle' },
  tradewind:  { title: 'page.tradewind.title', subtitle: 'page.tradewind.subtitle' },
  tide:       { title: 'page.tide.title', subtitle: 'page.tide.subtitle' },
  model:      { title: 'page.model.title', subtitle: 'page.model.subtitle' },
  settings:   { title: 'page.settings.title', subtitle: 'page.settings.subtitle' },
  mcp:        { title: 'page.mcp.title', subtitle: 'page.mcp.subtitle' },
};

function PageContent({ page, preselectSession, onClearPreselect, onNavigate }: {
  page: string; preselectSession?: string | null;
  onClearPreselect?: () => void;
  onNavigate: (page: string, targetId?: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const prevPageRef = useRef(page);
  const visitedRef = useRef<Set<string>>(new Set([page]));
  visitedRef.current.add(page);
  const visited = visitedRef.current;

  useLayoutEffect(() => {
    if (page === prevPageRef.current) return;
    prevPageRef.current = page;
    const active = containerRef.current?.querySelector(`.page-panel[data-page="${page}"]`) as HTMLElement | null;
    if (!active || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (!document.startViewTransition) freezeBackground();
    const releaseLocal = settleWorkspaceMounts(active);
    active.classList.add('page-panel--dissolve');
    const lifetime = new AbortController();
    const finishEntrance = () => {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      active.classList.remove('page-panel--dissolve');
    };
    // Once the user acts in this page its controls own the feedback. Wait for click
    // rather than pointerdown so a moving row does not jump out from under a press.
    const listener = { capture: true, signal: lifetime.signal };
    active.addEventListener('click', finishEntrance, listener);
    active.addEventListener('keydown', finishEntrance, listener);
    // The heading survives asynchronous changes to the page's column layout.
    // A provider list arriving mid-switch joins the same instant on its timeline.
    const heading = active.closest('.main-content')?.querySelector('.header__page-heading');
    const clock = heading?.getAnimations().find(animation =>
      animation instanceof CSSAnimation && animation.animationName === 'workspace-heading-in');
    if (clock) {
      active.addEventListener('animationstart', event => {
        if (event.animationName !== 'workspace-dissolve-in' || clock.startTime === null
          || !(event.target instanceof Element)) return;
        const motion = event.target.getAnimations().find(candidate =>
          candidate instanceof CSSAnimation && candidate.animationName === event.animationName);
        if (motion && motion.startTime !== clock.startTime) motion.startTime = clock.startTime;
      }, listener);
      void clock.finished.then(finishEntrance, finishEntrance);
    } else finishEntrance();
    return () => { releaseLocal(); finishEntrance(); };
  }, [page]);

  const show = (p: string): React.CSSProperties => ({
    display: page === p ? undefined : 'none',
    height: '100%',
  });
  const scrollArea: React.CSSProperties = { height: '100%', overflowY: 'auto' };

  return (
    <div ref={containerRef} style={{ height: '100%' }}>
      {Object.keys(PAGE_TITLES).map(id => {
        const active = page === id;
        const Page = (id === 'settings' ? active : visited.has(id)) ? loadedWorkspacePage(id) : undefined;
        const target = active ? preselectSession ?? undefined : undefined;
        return <div key={id} className="page-panel" data-page={id} style={show(id)}>
          {Page && <div style={scrollArea}><Page active={active} onNavigate={onNavigate}
            preselectSession={target} preselectOperation={target} preselectTask={target} onClearPreselect={onClearPreselect} /></div>}
        </div>;
      })}
    </div>
  );
}

export default function App() {
  const { t } = useLocale();
  const [activePage, setActivePage] = useState('agent');
  const activePageRef = useRef(activePage);
  const [requestedPage, setRequestedPage] = useState(activePage);
  const backgroundLayers = useRef<HTMLDivElement>(null);
  const [atmosphereScene, setAtmosphereScene] = useState<AtmosphereScene>('console');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [navigationTarget, setNavigationTarget] = useState<{
    page: string; id: string;
  } | null>(null);
  const [navigationError, setNavigationError] = useState<string | null>(null);
  const [skin, setSkin] = useState<SkinConfig>(getSkinConfig());
  const routeTransition = useRef<ViewTransition | null>(null);
  const workspaceViewport = useRef<HTMLDivElement>(null);
  const navigationRevision = useRef(0);
  const pageInfo = PAGE_TITLES[activePage] ?? PAGE_TITLES.agent;

  useEffect(() => {
    loadSkinConfig().then(setSkin);
    return subscribeSkin(setSkin);
  }, []);

  useEffect(scheduleIdleWorkspacePreloads, []);

  useLayoutEffect(() => {
    const viewport = workspaceViewport.current;
    if (!viewport) return;
    let width = viewport.clientWidth, height = viewport.clientHeight;
    const observer = new ResizeObserver(() => {
      if (width !== viewport.clientWidth || height !== viewport.clientHeight) {
        // A snapshot taken before a sidebar or window resize has stale clip bounds.
        routeTransition.current?.skipTransition();
        width = viewport.clientWidth;
        height = viewport.clientHeight;
      }
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  const handleNavigate = async (page: string, sessionId?: string) => {
    if (!Object.hasOwn(PAGE_TITLES, page)) return;
    // Acknowledge the choice in the sidebar while the outgoing title and page are captured.
    setRequestedPage(page);
    setNavigationError(null);
    const revision = ++navigationRevision.current;
    routeTransition.current?.skipTransition();
    if (page === activePageRef.current && !sessionId) return;
    try {
      const pending = preloadWorkspacePage(page);
      if (pending) await pending;
    } catch {
      if (navigationRevision.current === revision) {
        setRequestedPage(activePageRef.current);
        setNavigationError(page);
      }
      return;
    }
    if (navigationRevision.current !== revision) return;
    const outgoing = activePageRef.current;
    const commit = () => {
      if (navigationRevision.current !== revision) return;
      if (page === 'agent' || page === 'chat' || page === 'convection' || page === 'cyclone' || page === 'tradewind' || page === 'tide') {
        setAtmosphereScene(page === 'agent' ? 'console' : page === 'chat' ? 'monsoon' : page);
      }
      activePageRef.current = page;
      setActivePage(page);
      setNavigationTarget(sessionId ? { page, id: sessionId } : null);
    };
    if (page === outgoing || !workspaceViewport.current || !document.startViewTransition
        || !CSS.supports('selector(:active-view-transition-type(workspace-switch))')
        || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      commit();
      return;
    }
    const releaseLabels = prepareWorkspaceDeparture(workspaceViewport.current, outgoing, revision);
    const transition = document.startViewTransition({
      types: ['workspace-switch'],
      update: () => {
        releaseLabels();
        if (navigationRevision.current !== revision) return;
        // The outgoing frame has been captured. Only the destination may start an entrance.
        transition.types.add('workspace-arrival');
        flushSync(commit);
      },
    });
    routeTransition.current = transition;
    const clear = () => {
      releaseLabels();
      if (routeTransition.current === transition) routeTransition.current = null;
    };
    void transition.ready.catch(() => {});
    void transition.finished.then(clear, clear);
  };

  const bgType = skin.background?.type ?? 'none';
  const contourParams = skin.background?.contour;
  const windParams = skin.background?.wind;
  const texture = skin.texture;
  const useDefaultAtmosphere = bgType === 'none' && !hasSkinWallpaper(texture);

  return (
    <ErrorBoundary>
      <ConfirmProvider>
        <div ref={backgroundLayers} style={{ display: 'contents' }}>
          {useDefaultAtmosphere && <DefaultAtmosphere scene={atmosphereScene} lineOpacity={skin.atmosphereLineOpacity ?? 1} />}
          {texture?.layers.includes('video') && texture.video?.id && (
            <VideoBackground params={texture.video} />
          )}
          {bgType === 'contour' && contourParams && <ContourBackground params={contourParams} />}
          {bgType === 'wind' && windParams && <WindBackground params={windParams} />}
          {texture?.layers.includes('grid') && <div className="skin-grid-overlay" aria-hidden="true" />}
        </div>
        <div className="app-surfaces"
          style={{ display: 'flex', height: '100vh', width: '100vw', overflow: 'hidden' }}>
          <Sidebar
            activePage={requestedPage}
            collapsed={sidebarCollapsed}
            onNavigate={handleNavigate}
            onWarm={page => { void preloadWorkspacePage(page)?.catch(() => {}); }}
            onToggle={() => setSidebarCollapsed(value => !value)}
          />
          <div className="main-content"
            onPointerDownCapture={() => routeTransition.current?.skipTransition()}
            onKeyDownCapture={() => routeTransition.current?.skipTransition()}
            style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
            <Header title={t(pageInfo.title)} subtitle={t(pageInfo.subtitle)} onNavigate={handleNavigate} />
            <div ref={workspaceViewport} className="workspace-viewport" aria-busy={requestedPage !== activePage}>
              {navigationError && <div role="alert" className="agent-detail__error"
                style={{ position: 'absolute', top: 8, right: 18, zIndex: 2 }}>
                {t('nav.loadPageFailed', { page: t(PAGE_TITLES[navigationError].title) })}
              </div>}
              <BackdropSourceContext.Provider value={activePage === 'chat' || activePage === 'cyclone' || activePage === 'convection' ? backgroundLayers : null}>
                <PageContent page={activePage}
                  preselectSession={navigationTarget?.page === activePage ? navigationTarget.id : null}
                  onClearPreselect={() => setNavigationTarget(current => current === navigationTarget ? null : current)}
                  onNavigate={handleNavigate} />
              </BackdropSourceContext.Provider>
            </div>
          </div>
        </div>
      </ConfirmProvider>
    </ErrorBoundary>
  );
}
