import { useState, useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { getSessionSnapshot, saveSession, deleteSessionMessage, type ChatSession } from '../../store/chat';
import { useConfirm } from '../common/ConfirmDialog';
import type { Agent, ChatMessage } from '../../types';
import { useLocale } from '../../i18n/LocaleContext';
import { editInputAnswer } from '../../engine/chat/input-events';
import { ClientFrameworkError } from '../../api/error-contract';
import type { LatestRequest } from '../../lib/latest-request';

interface EditorOwner { sessionId: string; agentId: string }
interface MessageDraft {
  owner: EditorOwner;
  selection: LatestRequest;
  messageId: string;
  original: string;
  content: string;
  error?: string;
}

export function useMessageEditor(
  activeSessionId: string | null,
  selectedAgent: Agent | null,
  applySessionSnapshot: (session: ChatSession, visible: boolean) => void,
  captureSelection: () => LatestRequest,
) {
  const agentId = selectedAgent?.id;
  const owner = useMemo(() => activeSessionId && agentId ? { sessionId: activeSessionId, agentId } : null,
    [activeSessionId, agentId]);
  const visibleOwner = useRef(owner);
  useLayoutEffect(() => {
    visibleOwner.current = owner;
    return () => { visibleOwner.current = null; };
  }, [owner]);
  const [draft, setDraft] = useState<MessageDraft | null>(null);
  const saving = useRef(new Set<EditorOwner>());
  const currentDraft = draft && draft.owner === owner && draft.selection.isCurrent() ? draft : null;
  const confirm = useConfirm();
  const { t: translate } = useLocale();

  const deleteMessage = useCallback(async (msgId: string) => {
    if (!owner || visibleOwner.current !== owner) return;
    const selection = captureSelection();
    const current = () => selection.isCurrent() && visibleOwner.current === owner;
    if (!(await confirm({ title: translate('chat.page.deleteMessageTitle'), message: translate('chat.page.deleteMessageMessage'), confirmText: translate('common.delete'), danger: true }))) return;
    try {
      if (!current()) return;
      const session = await getSessionSnapshot(owner.sessionId, owner.agentId);
      if (!current() || !matchesOwner(session, owner)) return;
      const saved = await deleteSessionMessage(session, msgId);
      if (!current() || !matchesOwner(saved, owner)) return;
      applySessionSnapshot(saved, true);
      return true;
    } catch (error) {
      if (current()) alert(translate('chat.page.deleteMessageFailed', { detail: error instanceof Error ? error.message : String(error) }));
    }
  }, [owner, captureSelection, applySessionSnapshot, confirm, translate]);

  const startEdit = useCallback((msg: ChatMessage) => {
    if (owner && visibleOwner.current === owner) setDraft({ owner, selection: captureSelection(), messageId: msg.id,
      original: msg.content, content: msg.content });
  }, [owner, captureSelection]);

  const saveEdit = useCallback(async () => {
    if (!currentDraft) return;
    const { owner, selection, messageId, original } = currentDraft;
    const current = () => selection.isCurrent() && visibleOwner.current === owner;
    if (!current() || saving.current.has(owner)) return;
    saving.current.add(owner);
    const showError = (error: string) => setDraft(previous => previous?.owner === owner
      && previous.selection === selection ? { ...previous, error } : previous);
    try {
      const session = await getSessionSnapshot(owner.sessionId, owner.agentId);
      if (!current()) return;
      if (!matchesOwner(session, owner)) { showError(translate('chat.page.sessionMissing')); return; }
      const content = currentDraft.content.trim();
      const target = session.messages.find(message => message.id === messageId);
      if (!target || (target.content !== content && target.content !== original)) {
        showError(translate('chat.page.editMessageConflict'));
        return;
      }
      if (target.content !== content) {
        const messages = session.messages.map(message => message === target ? editInputAnswer(message, content) : message);
        const saved = await saveSession({ ...session, messages });
        if (!current() || !matchesOwner(saved, owner)) return;
        applySessionSnapshot(saved, true);
      }
      setDraft(previous => previous === currentDraft ? null : previous);
    } catch (error) {
      if (!current()) return;
      showError(error instanceof ClientFrameworkError && error.kind === 'conflict'
        ? translate('chat.page.editMessageConflict')
        : translate('chat.page.editMessageFailed', { detail: error instanceof Error ? error.message : String(error) }));
    } finally { saving.current.delete(owner); }
  }, [currentDraft, applySessionSnapshot, translate]);

  const cancelEdit = useCallback(() => setDraft(null), []);
  const setEditContent = useCallback((content: string) => setDraft(previous => previous
    ? { ...previous, content, error: undefined } : previous), []);

  return { editingMsgId: currentDraft?.messageId ?? null, editContent: currentDraft?.content ?? '',
    editError: currentDraft?.error, setEditContent, deleteMessage, startEdit, saveEdit, cancelEdit };
}

function matchesOwner(session: ChatSession | null, owner: EditorOwner): session is ChatSession {
  return session?.id === owner.sessionId && session.agentId === owner.agentId;
}
