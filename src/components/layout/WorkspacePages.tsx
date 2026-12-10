import type { ComponentType } from 'react';
import DashboardPage from '../agents/DashboardPage';
import ChatPage from '../chat/ChatPage';

interface WorkspacePageProps {
  active: boolean;
  onNavigate: (page: string, targetId?: string) => void;
  preselectSession?: string;
  preselectOperation?: string;
  preselectTask?: string;
  onClearPreselect?: () => void;
}

// The module promise includes the page's styles. Keep loaded components available
// for synchronous commits and leave visited pages mounted when switching away.
const components = new Map<string, ComponentType<WorkspacePageProps>>([
  ['agent', DashboardPage], ['chat', ChatPage],
]);
const loaders: Partial<Record<string, () => Promise<ComponentType<WorkspacePageProps>>>> = {
  tools: () => import('../tools/ToolsPage').then(page => page.default),
  skills: () => import('../skills/SkillsPage').then(page => page.default),
  convection: () => import('../../convection/ui/pages/ConvectionPage').then(page => page.default),
  cyclone: () => import('../../cyclone/ui/pages/CyclonePage').then(page => page.default),
  tradewind: () => import('../../tradewind/ui/pages/TradeWindPage').then(page => page.default),
  tide: () => import('../../tide/ui/TidePage').then(page => page.default),
  model: () => import('./SettingsPage').then(page => page.default),
  settings: () => import('../../runtime-settings/SettingsPage').then(page => page.default),
  mcp: () => import('../mcp/McpPage').then(page => page.McpPage),
};
const pending = new Map<string, Promise<void>>();
const idlePreloadPages = ['convection', 'cyclone', 'tradewind'] as const;

export function preloadWorkspacePage(page: string): Promise<void> | undefined {
  const load = loaders[page];
  if (!load || components.has(page)) return;
  const previous = pending.get(page);
  if (previous) return previous;
  const request = load().then(component => { components.set(page, component); })
    .finally(() => { pending.delete(page); });
  pending.set(page, request);
  return request;
}

export function loadedWorkspacePage(page: string) {
  return components.get(page);
}

export function scheduleIdleWorkspacePreloads() {
  if (typeof window.requestIdleCallback !== 'function') return;
  let index = 0;
  let idle: number | undefined;
  let disposed = false;

  function schedule() {
    const page = idlePreloadPages[index];
    if (disposed || !page) return;
    idle = window.requestIdleCallback(() => {
      // Let click- or hover-triggered imports settle before starting another page.
      if (pending.size) {
        void Promise.allSettled(pending.values()).then(schedule);
        return;
      }
      index += 1;
      const request = preloadWorkspacePage(page);
      if (request) void request.then(schedule, schedule);
      else schedule();
    });
  }

  if (document.readyState === 'complete') schedule();
  else window.addEventListener('load', schedule, { once: true });
  return () => {
    disposed = true;
    window.removeEventListener('load', schedule);
    if (idle !== undefined) window.cancelIdleCallback(idle);
  };
}
