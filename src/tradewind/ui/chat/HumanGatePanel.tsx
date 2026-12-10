/**
 * Human Gate 暂停点面板
 *
 * 触发：监听 tw-open-gate CustomEvent
 * 行为：展示可编辑的信封内容 → 人类编辑后点“继续” → 中心命令提交
 */
import { CloseIcon } from '../CloseIcon';
import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useLocale } from '../../../i18n/LocaleContext';
import { submitHumanGate } from '../execution-client';
import './human-gate-panel.css';

interface HumanGatePanelProps {
  nodeId: string;
  executionId: string;
  nodeLabel: string;
  envelopeContent: string;
  onClose: () => void;
}

export function HumanGatePanel({ executionId, nodeId, nodeLabel, envelopeContent, onClose }: HumanGatePanelProps) {
  const { t } = useLocale();
  const [content, setContent] = useState(envelopeContent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await submitHumanGate(executionId, nodeId, content.trim() || envelopeContent);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const isModified = content.trim() !== envelopeContent.trim();

  return createPortal(
    <div className="tw-gate-overlay glass-panel-backing">
      <div className="tw-gate-panel glass-panel-backing">
        <div className="tw-gate-panel__header">
          <span className="tw-gate-panel__title">{t('tradewind.chat.gate.title', { node: nodeLabel })}</span>
          <button type="button" className="tw-close-control tw-gate-panel__close" onClick={onClose} aria-label={t('tradewind.chat.gate.close')}><CloseIcon /></button>
        </div>
        <div className="tw-gate-panel__body">
          <div className="tw-gate-panel__section-title">
            {t('tradewind.chat.gate.envelope')} {isModified && <span style={{ color: '#f59e0b', fontSize: '0.8em' }}>{t('tradewind.chat.gate.modified')}</span>}
          </div>
          <textarea
            className="tw-gate-panel__editor"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            disabled={busy}
            rows={16}
          />
          {error && <div className="tw-gate-panel__error">{error}</div>}
        </div>
        <div className="tw-gate-panel__actions">
          <button
            className="tw-gate-panel__btn tw-gate-panel__btn--continue"
            onClick={submit}
            disabled={busy}
          >
            {isModified ? t('tradewind.chat.gate.submit') : t('tradewind.chat.gate.continue')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
