import { useState } from 'react';
import { updateProvider, type ProviderEntry } from '../../llm';
import { useLocale } from '../../i18n/LocaleContext';

export function ModelResponseWaitField({ provider, model, onRefresh }: {
  provider: ProviderEntry; model: string; onRefresh: () => void;
}) {
  const { locale } = useLocale();
  const zh = locale === 'zh-CN';
  const saved = provider.modelResponseWaitMinutes?.[model] ?? 30;
  const [draft, setDraft] = useState(String(saved));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const minutes = draft.trim() ? Number(draft) : 30;
    if (!Number.isSafeInteger(minutes) || minutes < 1) {
      setError(zh ? '请输入正整数分钟' : 'Enter a positive whole number of minutes'); return;
    }
    setDraft(String(minutes));
    if (minutes === saved || saving) return;
    setSaving(true); setError('');
    try {
      await updateProvider(provider.id, { modelResponseWaitMinutes: {
        ...provider.modelResponseWaitMinutes, [model]: minutes } });
      onRefresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setSaving(false); }
  };
  return <label className="provider-model-response-wait">
    <span>{zh ? '无响应等待（分钟）' : 'Response wait (minutes)'}</span>
    <input className="provider-model-response-wait__input"
      type="number" inputMode="numeric" min={1} step={1} value={draft} disabled={saving}
      aria-label={`${model} ${zh ? '无响应等待（分钟）' : 'response wait (minutes)'}`}
      aria-invalid={Boolean(error)} title={zh ? '从请求发送开始计时；收到思考、正文或工具参数后重新计时。' : 'Starts when sent; reasoning, text or tool arguments renew the wait.'}
      onChange={event => { setDraft(event.target.value); setError(''); }} onBlur={save}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
    {error && <span className="provider-model-response-wait__error" role="alert">{error}</span>}
  </label>;
}
