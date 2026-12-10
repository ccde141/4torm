import { withAgentActivity } from '../../../engine/shared/agent-activity.js';
import { frameworkSseErrorFromUnknown } from '../../../engine/shared/framework-error-transport.js';
import type { MonsoonEvent, MonsoonEventSink, MonsoonTurn, MonsoonTurnOutcome } from '../runtime/turn-contract.js';
import { BoundedSseWriter, type SseResponse } from './bounded-sse.js';

export interface MonsoonStreamResponse extends SseResponse {
  removeListener(event: 'close' | 'drain', listener: () => void): unknown;
}

export interface MonsoonStreamRuntime {
  trackExecution(work: () => Promise<void>): Promise<void>;
  markRunning(sessionId: string, runner: MonsoonTurn, runId: string): void | Promise<void>;
  isPrepared(sessionId: string, runner: MonsoonTurn, runId: string): boolean;
  startExecution(sessionId: string, runner: MonsoonTurn, runId: string): boolean;
  cancelTransport(sessionId: string, runner: MonsoonTurn, runId: string): void;
  markDelegationWaiting?(sessionId: string, runner: MonsoonTurn, runId: string, waiting: boolean): void;
  complete(sessionId: string, runner: MonsoonTurn, runId: string,
    status: MonsoonTurnOutcome, recordTerminal?: (status: MonsoonTurnOutcome) => Promise<void>):
    MonsoonTurnOutcome | undefined | Promise<MonsoonTurnOutcome | undefined>;
  fail(sessionId: string, runner: MonsoonTurn, runId: string,
    failure?: { code?: string; message?: string }): void | Promise<void>;
}

export interface MonsoonStreamOptions {
  response: MonsoonStreamResponse;
  runner: MonsoonTurn;
  runtime: MonsoonStreamRuntime;
  sessionId: string;
  runId: string;
  agentId: string;
  errorSource: string;
  execute: (emit: MonsoonEventSink) => Promise<unknown>;
  record?: (event: MonsoonEvent) => Promise<void>;
  replyAcceptance?: Extract<MonsoonEvent, { type: 'reply-accepted' }>;
  open?: () => void;
}

/** Owns the reserved turn from response setup through its final runtime release. */
export function runMonsoonTurnStream(options: MonsoonStreamOptions): Promise<void> {
  return options.runtime.trackExecution(() => executeTurnStream(options));
}

async function executeTurnStream(options: MonsoonStreamOptions): Promise<void> {
  const { response, runner, runtime, sessionId, runId, agentId, execute } = options;
  const cancel = () => runtime.cancelTransport(sessionId, runner, runId);
  const onDisconnect = () => { if (!response.writableEnded) cancel(); };
  response.once('close', onDisconnect);
  let writer: BoundedSseWriter | undefined;
  let answered = false;
  let completedEvent: Extract<MonsoonEvent, { type: 'done' }> | undefined;
  let deliveries = Promise.resolve();
  try {
    options.open?.();
    writer = new BoundedSseWriter(response, 1024 * 1024, cancel);
    await writer.comment('connected');
    await runtime.markRunning(sessionId, runner, runId);
    if (options.replyAcceptance && runtime.isPrepared(sessionId, runner, runId)) {
      if (!options.record) throw new Error('回复确认事件缺少持久化日志');
      await options.record(options.replyAcceptance);
      await writer.send(options.replyAcceptance);
    }
    // The handoff to the runner is synchronous after rechecking the exact claim.
    const started = runtime.startExecution(sessionId, runner, runId);
    if (started) await withAgentActivity(agentId, 'conversation', () => execute(event => {
      if (event.type === 'done') { completedEvent = event; return; }
      if (event.type === 'answer') answered = true;
      if (event.type === 'heartbeat') {
        runtime.markDelegationWaiting?.(sessionId, runner, runId, event.phase === 'delegation-waiting');
      }
      deliveries = deliveries.then(async () => {
        await options.record?.(event);
        await writer!.send(event);
      });
      void deliveries.catch(cancel);
      return deliveries;
    }));
    await deliveries;
    const status = started && runner.isSuspended() ? 'waiting' : answered ? 'completed' : 'aborted';
    const terminal = completedEvent ?? (!started ? { type: 'done' as const } : undefined);
    const settled = await runtime.complete(sessionId, runner, runId, status, terminal
      ? async output => { await options.record?.({ ...terminal, status: output }); } : undefined);
    if (terminal && settled) await writer.send({ ...terminal, status: settled } satisfies MonsoonEvent);
    writer.finish();
  } catch (caught) {
    let error = caught;
    try { await deliveries; } catch (deliveryError) { error = deliveryError; }
    await finishFailedTurn(options, writer, error);
  } finally {
    response.removeListener('close', onDisconnect);
  }
}

async function finishFailedTurn(
  options: MonsoonStreamOptions, writer: BoundedSseWriter | undefined, error: unknown,
): Promise<void> {
  const { response, runtime, sessionId, runId, runner, errorSource } = options;
  const failure = frameworkSseErrorFromUnknown(error, errorSource);
  let canReport = Boolean(writer);
  try { if (writer) await options.record?.(failure); }
  catch (recordError) {
    canReport = false;
    console.error('[monsoon] 无法记录失败事件', recordError);
  }
  try { await runtime.fail(sessionId, runner, runId, failure); }
  catch (persistenceError) {
    response.destroy();
    console.error('[monsoon] 无法记录失败终态', persistenceError);
    throw persistenceError;
  }
  if (!writer || !canReport) { response.destroy(); return; }
  try { await writer.send(failure); writer.finish(); }
  catch (writeError) {
    response.destroy();
    console.error('[monsoon] 无法发送失败事件', writeError);
  }
}
