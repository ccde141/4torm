import { compactionUnavailable } from './monsoon-commands';
import { backendFetch } from '../../lib/backend-client';
import { useRef, useState } from 'react';
import { mayApplyAskSnapshot } from '../../engine/chat/ask-status';
import { decidePendingAskInputRoute, findLatestAnswerableAsk } from '../../engine/chat/pending-ask';
import { deleteConversationAttachment, uploadImageDraft } from '../../engine/chat/image-attachments';
import { requestConversationStop } from '../../engine/chat/conversation-stop';
import { resumeMonsoonTurn } from '../../engine/chat/resume-turn';
import { submitMonsoonTurn } from '../../engine/chat/submit-turn';
import { launchMonsoonTurn } from '../../engine/chat/turn-launcher';
import {
  createSession, generateMessageId, getSession, getSessionSnapshot,
  nameCompletedSession, saveSession, type ChatSession,
} from '../../store/chat';
import type { Agent, ChatMessage } from '../../types';
import type { MessageKey, MessageValues } from '../../i18n/locale';
import type { useStreamRunners } from './useStreamRunners';
import type { useHumanInput } from './useHumanInput';
import type { useSessionList } from './useSessionList';
import type { useMonsoonImages } from './useMonsoonImages';
import type { useMonsoonScroll } from './useMonsoonScroll';
import type { useMonsoonTaskboard } from './useMonsoonTaskboard';
import { useAskReplyFeedback } from './useAskReplyFeedback';
import { readSessionModelPreference } from './session-model-choice';
import { monsoonDraftKey, type useMonsoonComposerDrafts } from './useMonsoonComposerDrafts';

type Translate = (key: MessageKey, values?: MessageValues) => string;
type ComposerDraft = ReturnType<typeof useMonsoonComposerDrafts>['draft'];
type DraftWrite = { draft: ComposerDraft; message: ChatMessage };

interface MonsoonActionOptions {
  selectedAgent: Agent | null;
  selectedModel: string;
  activeSessionId: string | null;
  streaming: boolean;
  input: string;
  messages: ChatMessage[];
  setMessages(messages: ChatMessage[]): void;
  setStreaming(value: boolean): void;
  messagesRef: React.RefObject<ChatMessage[]>;
  selectedAgentIdRef: React.RefObject<string | null>;
  activeSessionIdRef: React.RefObject<string | null>;
  runners: ReturnType<typeof useStreamRunners>;
  human: ReturnType<typeof useHumanInput>;
  sessions: ReturnType<typeof useSessionList>;
  images: ReturnType<typeof useMonsoonImages>;
  composer: ReturnType<typeof useMonsoonComposerDrafts>;
  scroll: ReturnType<typeof useMonsoonScroll>;
  taskboard: ReturnType<typeof useMonsoonTaskboard>;
  translate: Translate;
}

export function useMonsoonActions(options: MonsoonActionOptions) {
  const sending = useRef(false);
  const [startingTurnFor, setStartingTurnFor] = useState<string | null>(null);
  const [stopFailure, setStopFailure] = useState<{ sessionId: string; runId: string; detail: string }>();
  const replying = useRef(new Set<string>());
  const attemptedWrites = useRef(new Map<string, DraftWrite>());
  const askCheckSequence = useRef(0);
  const pendingAsk = findLatestAnswerableAsk(options.messages);
  const askFeedback = useAskReplyFeedback(options.activeSessionId, pendingAsk, options.streaming);

  const answer = async (messageId: string, answerText: string, fromComposer = false) => {
    const { selectedAgent: agent, activeSessionId: sessionId } = options;
    if (!agent || !sessionId || options.sessions.isCollaborationSaving()) return;
    const target = findLatestAnswerableAsk(options.messagesRef.current);
    if (!target || target.id !== messageId) {
      askFeedback.report(messageId, 'expired'); return;
    }
    if (decidePendingAskInputRoute(target, askFeedback.feedback, options.streaming) !== 'answer'
      || replying.current.has(sessionId)) return;
    replying.current.add(sessionId);
    askFeedback.report(messageId, 'submitting');
    try {
      await resumeAsk(options, agent, sessionId, target.runId, messageId, answerText, {
        accepted: () => {
          askFeedback.report(messageId, 'accepted');
          if (fromComposer) options.composer.clearSubmitted(options.composer.ownerKey, options.composer.draft);
        },
        rejected: detail => {
          askFeedback.report(messageId, 'failed', detail);
          void askFeedback.check();
        },
        uncertain: detail => askFeedback.report(messageId, 'unknown', detail),
      });
    } catch (error) {
      askFeedback.report(messageId, 'failed', String(error));
    }
    finally { replying.current.delete(sessionId); }
  };

  const send = async (command?: '/compact') => {
    const text = command ?? options.input.trim();
    const drafts = options.images.drafts;
    if ((!text && !drafts.length) || !options.selectedAgent || options.human.busy || options.images.preparing
      || options.sessions.isCollaborationSaving()) return;
    const target = findLatestAnswerableAsk(options.messagesRef.current);
    const route = decidePendingAskInputRoute(target, askFeedback.feedback, options.streaming);
    if (text === '/compact') {
      const reason = compactionUnavailable({ session: !!options.activeSessionId,
        busy: options.streaming || route !== 'new' || sending.current || options.human.busy
          || (!!options.activeSessionId && options.runners.runners.current.has(options.activeSessionId))
          || options.human.pending.some(entry => options.human.isWorking(entry.input.id)),
        compacting: options.sessions.compacting, images: drafts.length > 0,
        history: options.messagesRef.current.some(message => message.role === 'user' || message.role === 'assistant') });
      if (reason) { options.images.setError(options.translate(reason)); return; }
      sending.current = true;
      try {
        const session = options.activeSessionId ? await getSession(options.activeSessionId, options.selectedAgent.id) : null;
        if (session && await options.sessions.compactSession(session) && !command) {
          options.composer.clearSubmitted(options.composer.ownerKey, options.composer.draft);
        }
      } catch (error) { options.images.setError(String(error)); }
      finally { sending.current = false; }
      return;
    }
    if (route === 'blocked') return;
    if (route === 'answer' && target) {
      if (drafts.length) { options.images.setError(options.translate('chat.ask.noImages')); return; }
      await answer(target.id, text, true); return;
    }
    const pending = options.human.pending.find(entry => entry.input.content === text);
    if (pending) { await options.human.check(pending, true); return; }
    if (route === 'steer' || options.human.pending.some(entry => options.human.isWorking(entry.input.id))) {
      await steer(options, text, drafts.length > 0); return;
    }
    if (options.sessions.compacting || sending.current) return;
    sending.current = true;
    setStartingTurnFor(options.activeSessionId);
    try { await submit(options, text, attemptedWrites.current); }
    finally { sending.current = false; setStartingTurnFor(null); }
  };

  const stop = () => {
    const sessionId = options.activeSessionId;
    if (!sessionId) return;
    if (options.sessions.compacting) { options.sessions.cancelCompaction(); return; }
    const runner = options.runners.runners.current.get(sessionId);
    if (!runner || runner.userStopped) return;
    const runId = runner.runId;
    if (!runId) { options.images.setError('执行标识尚未建立，无法安全停止'); return; }
    options.images.setError('');
    setStopFailure(undefined);
    void requestConversationStop(sessionId, runId, runner).catch(error => {
      if (options.activeSessionIdRef.current === sessionId && options.runners.runners.current.get(sessionId) === runner
        && options.runners.isCurrentRun(sessionId, runId)) {
        setStopFailure({ sessionId, runId, detail: error instanceof Error ? error.message : String(error) });
      }
    });
  };
  const checkAsk = async () => {
    const sessionId = options.activeSessionId;
    if (!sessionId) return;
    const baseline = { sessionId, messages: options.messagesRef.current,
      sequence: ++askCheckSequence.current };
    try {
      const session = await getSessionSnapshot(sessionId);
      if (!session || !mayApplyAskSnapshot(baseline, {
        sessionId: options.activeSessionIdRef.current,
        messages: options.messagesRef.current, sequence: askCheckSequence.current,
        busy: replying.current.has(sessionId) || options.runners.runners.current.has(sessionId),
      })) return;
      options.setMessages(session.messages);
      if (findLatestAnswerableAsk(session.messages)?.id === pendingAsk?.id) await askFeedback.check();
    } catch (error) { options.images.setError(String(error)); }
  };
  const feedback = askFeedback.feedback;
  const waitingAskRunId = pendingAsk && feedback?.askId === pendingAsk.id
    && (feedback.status === 'waiting' || feedback.status === 'failed') ? pendingAsk.runId : undefined;
  return { answer, send, stop, compacting: options.sessions.compacting, askFeedback, waitingAskRunId, checkAsk,
    stopError: stopFailure?.sessionId === options.activeSessionId
      && options.runners.isCurrentRun(stopFailure.sessionId, stopFailure.runId) ? stopFailure.detail : undefined,
    startingTurn: startingTurnFor !== null && startingTurnFor === options.activeSessionId,
    isStartingTurn: () => sending.current || (!!options.activeSessionId && replying.current.has(options.activeSessionId)),
    forgetDraftWrite: (id: string) => attemptedWrites.current.delete(id) };
}

async function resumeAsk(options: MonsoonActionOptions, agent: Agent, sessionId: string,
  waitingRunId: string, messageId: string, answer: string,
  feedback: { accepted(): void; rejected(detail: string): void; uncertain(detail: string): void }) {
  await resumeMonsoonTurn({ sessionId, agent, model: readSessionModelPreference(sessionId) ?? '',
    askMessageId: messageId, waitingRunId, answer }, {
    request: backendFetch, loadSession: getSession,
    onCompaction: event => options.runners.onCompaction(sessionId, event),
    begin: (abort, initial) => {
      options.runners.register(sessionId, abort, initial);
      if (options.activeSessionIdRef.current === sessionId) options.setStreaming(true);
      else options.runners.background(sessionId);
    },
    emit: messages => options.runners.emit(sessionId, messages),
    syncLatest: messages => {
      if (options.activeSessionIdRef.current === sessionId) options.setMessages(messages);
    },
    bufferedMessages: () => options.runners.runners.current.get(sessionId)?.messages,
    isAbandoned: () => options.runners.runners.current.get(sessionId)?.abandoned ?? false,
    saveSession, refreshSessions: options.sessions.refreshSessions,
    applyTaskboard: board => { if (options.activeSessionIdRef.current === sessionId) options.taskboard.applyAgent(board); },
    generateMessageId, nameSession: nameCompletedSession,
    errorMessage: detail => options.translate('chat.page.error', { detail }),
    saveFailureMessage: detail => options.translate('chat.page.replySaveFailed', { detail }),
    persistenceError: options.images.setError,
    ...feedback,
    finalize: completed => {
      options.runners.finalize(sessionId, completed);
      void options.sessions.refreshSessions(agent);
    },
  });
}

async function steer(options: MonsoonActionOptions, text: string, hasImages: boolean) {
  if (hasImages) { options.images.setError(options.translate('chat.page.imageAfterReply')); return; }
  try { await options.human.send(text); }
  catch (error) { options.images.setError(String(error)); }
}

async function submit(options: MonsoonActionOptions, text: string, attemptedWrites: Map<string, DraftWrite>) {
  const agent = options.selectedAgent!;
  const startingSessionId = options.activeSessionId;
  const startingMessages = options.messagesRef.current;
  const requestedModel = startingSessionId ? readSessionModelPreference(startingSessionId) ?? '' : options.selectedModel;
  let presentedMessageId: string | undefined;
  let draftOwner = options.composer.ownerKey;
  const submitted = options.composer.draft;
  const priorWrite = startingSessionId ? attemptedWrites.get(startingSessionId) : undefined;
  const retry = priorWrite && priorWrite.draft.textEdit === submitted.textEdit && priorWrite.draft.images === submitted.images
    ? priorWrite : undefined;
  const isVisible = (id: string | null) => options.selectedAgentIdRef.current === agent.id
    && options.activeSessionIdRef.current === id;
  const report = (detail: string) => options.composer.update(draftOwner, draft => ({ ...draft, imageError: detail }));
  const clearSubmitted = () => options.composer.clearSubmitted(draftOwner, submitted);
  let checked: ChatSession | null | undefined;
  if (retry && startingSessionId) {
    try { checked = await readDraftSession(agent.id, startingSessionId); }
    catch {
      report(options.translate('chat.page.draftSaveUnconfirmed'));
      return;
    }
    if (checked && containsDraftMessage(checked, retry.message)) {
      attemptedWrites.delete(startingSessionId);
      clearSubmitted();
      options.sessions.applySessionSnapshot(checked, isVisible(startingSessionId));
      report(options.translate('chat.page.draftSavedNoRun'));
      return;
    }
  }
  await submitMonsoonTurn({ agent, model: requestedModel, sessionId: startingSessionId,
    text, drafts: options.images.drafts, messages: startingMessages,
    requireAllImages: options.images.requireAllImages }, {
    hasRunner: id => options.runners.runners.current.has(id),
    presentRunner: options.runners.reconnect, createSession,
    loadSession: id => checked !== undefined ? Promise.resolve(checked) : getSession(id, agent.id),
    deleteImage: deleteConversationAttachment, uploadImage: uploadImageDraft,
    generateMessageId: () => retry?.message.id ?? generateMessageId(),
    prepared: turn => {
      if (!isVisible(turn.sessionId)) return;
      if (presentedMessageId !== turn.message.id) {
        presentedMessageId = turn.message.id;
        options.scroll.prepareOutgoing(turn.message.id);
      }
      options.setMessages(turn.messages);
      options.images.setError(''); options.setStreaming(true);
    },
    rollback: (id, original) => {
      if (isVisible(id)) {
        if (presentedMessageId) options.scroll.forgetOutgoing(presentedMessageId);
        options.setMessages(original); options.setStreaming(false);
      }
    },
    sessionCreated: created => {
      if (draftOwner) {
        const createdKey = monsoonDraftKey(agent.id, created.id);
        options.composer.move(draftOwner, createdKey);
        draftOwner = createdKey;
      }
      options.sessions.refreshSessions(agent);
      if (isVisible(startingSessionId)) {
        options.activeSessionIdRef.current = created.id;
        options.sessions.activateCreatedSession(created);
      }
    },
    launch: value => launch(options, { ...value, model: requestedModel || value.session.model || agent.model }, {
      submitted, attemptedWrites, isVisible, clearSubmitted, report,
    }),
    reportError: error => report(String(error)),
  });
}

async function readDraftSession(agentId: string, sessionId: string) {
  const snapshot = await getSessionSnapshot(sessionId, agentId, AbortSignal.timeout(5_000));
  if (snapshot && (snapshot.agentId !== agentId || snapshot.id !== sessionId)) throw new Error('Session identity conflict');
  return snapshot;
}

function containsDraftMessage(session: ChatSession, message: ChatMessage) {
  return session.messages.some(saved => saved.id === message.id && saved.role === 'user' && saved.content === message.content);
}

function launch(options: MonsoonActionOptions, value: Parameters<typeof launchMonsoonTurn>[0], write: {
  submitted: ComposerDraft;
  attemptedWrites: Map<string, DraftWrite>;
  isVisible(id: string): boolean;
  clearSubmitted(): void;
  report(detail: string): void;
}) {
  const source = value.messages.at(-1)!;
  const sessionId = value.session.id;
  let inputSaved = false;
  let restored: ChatSession | null = null;
  let saveFailure: string | undefined;
  return launchMonsoonTurn(value, {
    hasRunner: id => options.runners.runners.current.has(id),
    register: options.runners.register, emit: options.runners.emit,
    onCompaction: options.runners.onCompaction,
    present: id => options.activeSessionIdRef.current === id
      ? void options.runners.reconnect(id) : options.runners.background(id),
    isAbandoned: id => options.runners.runners.current.get(id)?.abandoned ?? false,
    finalize: (id, completed) => {
      const abandoned = options.runners.finalize(id, completed);
      if (saveFailure && !abandoned) {
        if (restored) options.sessions.applySessionSnapshot(restored, write.isVisible(id));
        else if (write.isVisible(id)) options.setMessages(value.session.messages);
        write.report(saveFailure);
      }
      void options.sessions.refreshSessions(value.agent);
    },
    saveSession: async session => {
      if (inputSaved) return saveSession(session);
      try {
        const saved = await saveSession(session);
        inputSaved = true;
        write.attemptedWrites.delete(sessionId);
        write.clearSubmitted();
        return saved;
      } catch (error) {
        if (options.runners.runners.current.get(sessionId)?.abandoned) throw error;
        write.attemptedWrites.set(sessionId, { draft: write.submitted, message: source });
        saveFailure = options.translate('chat.page.error', { detail: String(error) });
        try {
          restored = await readDraftSession(value.agent.id, sessionId);
          if (restored && containsDraftMessage(restored, source)) {
            write.attemptedWrites.delete(sessionId);
            write.clearSubmitted();
            saveFailure = options.translate('chat.page.draftSavedNoRun');
          }
        } catch {
          saveFailure = options.translate('chat.page.draftSaveUnconfirmed');
        }
        throw error;
      }
    },
    refreshSessions: options.sessions.refreshSessions, generateMessageId,
    applyTaskboard: (id, board) => {
      if (options.activeSessionIdRef.current === id) options.taskboard.applyAgent(board);
    },
    reportError: error => {
      if (options.activeSessionIdRef.current === value.session.id) options.images.setError(String(error));
    },
  });
}
