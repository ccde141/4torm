import type { Envelope, ExecutionContext } from '../foundation/types/index.js';
import type { HandoffSelection } from '../foundation/handoff-target.js';
import { BUILTIN_EVENT_IDS } from '../foundation/types/index.js';
import { markEnvelopePending, markEnvelopeDone } from '../foundation/node-status-store.js';
import { abortableSleep, readDeliveryDelaySec } from './delivery-delay.js';
import type { NodeEnvelopePhase, NodeRunner } from './node-runner.js';

interface Delivery { output: string; target?: HandoffSelection }

/** 仅 waitForInputs 产生的正式信封拥有交接权；聊天与横向联络不经过这里。 */
export async function runAgentEnvelopeLoop(context: ExecutionContext, runner: NodeRunner,
  updatePhase: (phase: NodeEnvelopePhase) => void): Promise<void> {
  while (!context.signal.aborted) {
    try {
      const envelopes = await context.waitForInputs();
      if (context.signal.aborted || !envelopes.length) return;
      updatePhase('handling');
      markEnvelopePending(context.executionId, context.nodeId);
      try {
        const result = await processEnvelope(context, runner, envelopes);
        if (context.signal.aborted) return;
        updatePhase('pending-delivery');
        const delaySec = readDeliveryDelaySec(context.nodeConfig);
        if (delaySec > 0) {
          await context.emit(BUILTIN_EVENT_IDS.DELIVERY_DELAY, { seconds: delaySec });
          if (await abortableSleep(delaySec, context.signal) === 'aborted') return;
        }
        await context.sendHandoff(result.output, BUILTIN_EVENT_IDS.HANDOFF, undefined, undefined, result.target);
        updatePhase('awaiting-next');
        await context.emit(BUILTIN_EVENT_IDS.WORK_DONE);
      } finally { markEnvelopeDone(context.executionId, context.nodeId); }
    } catch (error) {
      if ((error as Error).name === 'BufferAbortError') return;
      throw error;
    }
  }
}

function processEnvelope(context: ExecutionContext, runner: NodeRunner, envelopes: Envelope[]): Promise<Delivery> {
  const content = envelopes.map((envelope, index) => {
    const position = envelopes.length > 1 ? ` ${index + 1}/${envelopes.length}` : '';
    const source = context.nodeLabelMap[envelope.source] ?? envelope.source;
    return `[系统信息：正式信封${position}]\n上游：${source}；入口端口：${envelope.portIndex}\n\n${envelope.content}`;
  }).join('\n\n');
  return new Promise((resolve, reject) => {
    const aborted = () => resolve({ output: '' });
    context.signal.addEventListener('abort', aborted, { once: true });
    runner.push({ source: 'envelope', content, recallInput: envelopes.map(envelope => envelope.content).join('\n\n'),
      envelopeId: envelopes[0].envelopeId,
      activationId: envelopes[0].activationId,
      onComplete: (output, info) => { context.signal.removeEventListener('abort', aborted); resolve({ output, ...info }); },
      onFailure: error => { context.signal.removeEventListener('abort', aborted); reject(error); } });
  });
}
