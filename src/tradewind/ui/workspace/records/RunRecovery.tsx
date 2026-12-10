import { useCallback, useEffect, useRef, useState } from 'react';
import { continueWorkflowRun, readWorkflowRunRecovery } from './records-client';
import { useRecordQuery } from './useRecordQuery';

export function RunRecovery({ workflowId, executionId, english, refreshKey, onContinued }: {
  workflowId: string;
  executionId: string;
  english: boolean;
  refreshKey: string;
  onContinued(): void;
}) {
  const [pending, setPending] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const read = useCallback(() => readWorkflowRunRecovery(workflowId, executionId), [workflowId, executionId]);
  const query = useRecordQuery(JSON.stringify([workflowId, executionId]), read, `${refreshKey}:${attempt}`);
  const recovery = query.data;
  const words = english ? {
    loading: 'Checking the recovery point…', queued: 'Saved envelope ready for the original run to continue.',
    blocked: 'The saved envelope is currently blocked. Refresh to check its status.',
    busy: 'Another run of this workflow is active. The saved envelope is still available.',
    independentRound: 'This run has a separate node conversation or contact record. Review it before taking further action.',
    started: 'This node had already started. Review its recorded results before taking further action.',
    completed: 'The saved checkpoint records a completed run.',
    unavailable: 'This run is available as an interruption record.',
    resume: 'Continue original run', continuing: 'Continuing…', accepted: 'Continuation started.',
  } : {
    loading: '正在核验恢复位置…', queued: '原运行可从已保存的信封继续。',
    blocked: '已保存的信封目前无法继续，请刷新核对状态。',
    busy: '这个工作流已有其他运行，待处理信封仍保留。',
    independentRound: '有独立节点对话或联络记录，核对后处理。',
    started: '该节点已开始处理。请先核对本次运行结果。',
    completed: '已保存的检查点记录了运行完成。',
    unavailable: '本次运行保留为中断记录。',
    resume: '继续原运行', continuing: '正在继续…', accepted: '原运行已接续。',
  };

  async function resume() {
    if (pending || accepted || query.loading || query.error || recovery?.state !== 'queued' || !recovery.canResume) return;
    setPending(true);
    setError('');
    try {
      await continueWorkflowRun(workflowId, executionId, recovery.revision);
      if (!mounted.current) return;
      setAccepted(true);
      onContinued();
    } catch (failure) {
      if (mounted.current) {
        setError(failure instanceof Error ? failure.message : String(failure));
        setAttempt(value => value + 1);
      }
    } finally { if (mounted.current) setPending(false); }
  }

  let note = accepted ? words.accepted : recovery ? words[recovery.state] : query.loading ? words.loading : '';
  if (!accepted && recovery?.state === 'queued' && !recovery.canResume) {
    const blockedNotes = { 'workflow-busy': words.busy, 'not-crashed': words.blocked,
      'independent-node-round': words.independentRound };
    note = recovery.blockReason ? blockedNotes[recovery.blockReason] : words.blocked;
  }
  return <div className="tw-record-run-recovery">
    {note && <p role="status">{note} {recovery && recovery.state !== 'unavailable' && recovery.state !== 'completed'
      && <code>{recovery.nodeId}</code>}</p>}
    {(error || query.error) && <p role="alert" className="tw-record-error">{error || query.error}</p>}
    {!accepted && recovery?.state === 'queued' && recovery.canResume && <button type="button"
      disabled={pending || query.loading || !!query.error} onClick={() => void resume()}>
      {pending ? words.continuing : words.resume}
    </button>}
  </div>;
}
