import { useCallback, useEffect, useRef, useState } from 'react';
import { backendFetch } from '../../../lib/backend-client';
import { readCycloneError, type CycloneView } from './cyclone-page-model';
import { resolveLoadedSeatEditor } from './seat-editor-state';
import { useCyclonePanelSwitch } from './useCyclonePanelSwitch';

export function useCycloneWorkspaceView(workshopId: string | null, loadFailed: string) {
  const [view, setView] = useState<CycloneView>(null);
  const viewRef = useRef(view); viewRef.current = view;
  const editorRead = useRef<AbortController | null>(null);
  useEffect(() => () => editorRead.current?.abort(), [workshopId]);
  const { panelRef, switchPanel } = useCyclonePanelSwitch<HTMLDivElement>();
  const selectView = useCallback((next: CycloneView, updateTabs?: () => void) => {
    editorRead.current?.abort();
    const current = viewRef.current;
    const same = current?.kind === next?.kind
      && (!current || !('id' in current) || (next && 'id' in next && current.id === next.id));
    switchPanel(() => { updateTabs?.(); setView(next); }, !!same);
  }, [switchPanel]);

  function finishEditor(commit: () => void, seatId: string, request: AbortController) {
    if (request.signal.aborted) return;
    // A fast read joins the entrance already in flight. A slow read dissolves
    // the loading panel into its actual form when the response becomes available.
    if (viewRef.current?.kind !== 'loading-seat' || viewRef.current.id !== seatId
        || panelRef.current?.hasAttribute('data-cyclone-panel-arrival')) commit();
    else switchPanel(() => { if (!request.signal.aborted) commit(); });
  }

  async function loadEditor(id: string, seatId: string) {
    const request = new AbortController();
    editorRead.current = request;
    try {
      const response = await backendFetch(`/api/cyclone/workshop/${id}/seat/${seatId}/status`, { signal: request.signal });
      if (!response.ok) throw new Error(await readCycloneError(response, loadFailed));
      const seat = await response.json();
      const draft = { agentId: seat.agentId, title: seat.title, rolePrompt: seat.rolePrompt || '',
        duty: seat.duty || '', overrideAgentRole: !!seat.overrideAgentRole };
      finishEditor(() => setView(current => resolveLoadedSeatEditor(current, seatId, draft)), seatId, request);
    } catch (error) {
      if (request.signal.aborted) return;
      finishEditor(() => setView(current => current?.kind === 'loading-seat' && current.id === seatId
        ? { ...current, error: error instanceof Error ? error.message : loadFailed } : current), seatId, request);
    }
  }
  function openEditSeat(seatId: string) {
    if (!workshopId) return;
    editorRead.current?.abort();
    switchPanel(() => {
      setView({ kind: 'loading-seat', id: seatId });
      void loadEditor(workshopId, seatId);
    });
  }
  const cancelEditor = () => editorRead.current?.abort();
  return { view, viewRef, setView, selectView, openEditSeat, cancelEditor, panelRef, switchPanel };
}
