import { useId, useRef, useState } from 'react';
import { useLocale } from '../../i18n/LocaleContext';
import { useConfirm } from '../common/ConfirmDialog';
import { GlassOptionPicker } from '../common/GlassOptionPicker';
import {
  customParameterText,
  defineCustomParameter,
  readCustomParameterDefinitions,
  removeCustomParameter,
  setCustomParameterFromText,
} from '../../llm/custom-provider-parameters';
import {
  updateProvider,
  type ProviderCustomParameterDefinition,
  type ProviderCustomParameterKind,
  type ProviderEntry,
} from '../../llm';
import './ProviderCustomParameters.css';

export function ProviderCustomParametersForm({ provider, onRefresh }: {
  provider: ProviderEntry;
  onRefresh: () => void;
}) {
  const { t } = useLocale();
  const confirm = useConfirm();
  const removePending = useRef(false);
  const [removing, setRemoving] = useState(false);
  const [path, setPath] = useState('');
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<ProviderCustomParameterKind>('string');
  const [options, setOptions] = useState('');
  const [error, setError] = useState('');
  const storedDefinitions = readCustomParameterDefinitions(provider.customParameterDefinitions);
  const definitions = storedDefinitions.definitions;

  const addDefinition = async () => {
    if (removePending.current) return;
    try {
      const definition = defineCustomParameter(definitions, {
        path,
        label,
        kind,
        ...(kind === 'select' ? { options: options.split(',') } : {}),
      });
      await updateProvider(provider.id, {
        customParameterDefinitions: [...definitions, definition],
      });
      setPath('');
      setLabel('');
      setOptions('');
      setKind('string');
      setError('');
      onRefresh();
    } catch (cause) {
      setError(errorMessage(cause, t('model.provider.customSaveFailed')));
    }
  };

  const saveValue = async (definition: ProviderCustomParameterDefinition, text: string) => {
    if (removePending.current) return;
    try {
      const customRequestParameters = setCustomParameterFromText(
        provider.customRequestParameters ?? {}, definition, text,
      );
      await updateProvider(provider.id, { customRequestParameters });
      setError('');
      onRefresh();
    } catch (cause) {
      setError(errorMessage(cause, t('model.provider.customSaveFailed')));
    }
  };

  const removeDefinition = async (definition: ProviderCustomParameterDefinition) => {
    if (removePending.current) return;
    removePending.current = true;
    try {
      if (!(await confirm({
        title: t('model.provider.customRemoveTitle', { name: definition.label, path: definition.path }),
        message: t('model.provider.customRemoveMessage', { provider: provider.label || t('model.provider.unnamed') }),
        confirmText: t('model.provider.customRemove'), danger: true,
      }))) return;
      setRemoving(true);
      setError('');
      await updateProvider(provider.id, {
        customParameterDefinitions: definitions.filter(item => item.id !== definition.id),
        customRequestParameters: removeCustomParameter(
          provider.customRequestParameters ?? {}, definition.path,
        ),
      });
      setError('');
      onRefresh();
    } catch (cause) {
      setError(errorMessage(cause, t('model.provider.customSaveFailed')));
    } finally {
      removePending.current = false;
      setRemoving(false);
    }
  };

  return <section className="provider-custom-parameters">
    <header>
      <div><strong>{t('model.provider.customTitle')}</strong><small>{t('model.provider.customHint')}</small></div>
    </header>
    {definitions.length > 0 && <div className="provider-custom-list">
      {definitions.map(definition => <CustomParameterField
        key={`${definition.id}:${customParameterText(provider.customRequestParameters, definition)}`}
        definition={definition}
        initialValue={customParameterText(provider.customRequestParameters, definition)}
        removing={removing}
        onSave={saveValue}
        onRemove={removeDefinition}
      />)}
    </div>}
    {storedDefinitions.invalidCount > 0 && <div className="provider-custom-error" role="alert">{t('model.provider.customInvalidDefinitions', { count: storedDefinitions.invalidCount })}</div>}
    <div className="provider-custom-builder">
      <label><span>{t('model.provider.customPath')}</span><input value={path} onChange={event => setPath(event.target.value)} placeholder="reasoning_effort" /></label>
      <label><span>{t('model.provider.customLabel')}</span><input value={label} onChange={event => setLabel(event.target.value)} placeholder={t('model.provider.customLabelPlaceholder')} /></label>
      <div className="provider-custom-choice">
        <span>{t('model.provider.customType')}</span>
        <GlassOptionPicker<ProviderCustomParameterKind> label={t('model.provider.customType')} value={kind} onChange={setKind}
          options={CUSTOM_KINDS.map(value => ({ value, label: t(CUSTOM_KIND_LABELS[value]) }))} />
      </div>
      {kind === 'select' && <label className="provider-custom-options"><span>{t('model.provider.customOptions')}</span><input value={options} onChange={event => setOptions(event.target.value)} placeholder="low, medium, high" /></label>}
      <button type="button" className="capability-button capability-button--secondary" onClick={addDefinition}>{t('model.provider.customAdd')}</button>
    </div>
    {error && <div className="provider-custom-error" role="alert">{error}</div>}
  </section>;
}

function CustomParameterField({ definition, initialValue, removing, onSave, onRemove }: {
  definition: ProviderCustomParameterDefinition;
  initialValue: string;
  removing: boolean;
  onSave: (definition: ProviderCustomParameterDefinition, text: string) => void;
  onRemove: (definition: ProviderCustomParameterDefinition) => void;
}) {
  const { t } = useLocale();
  const fieldId = useId();
  const [value, setValue] = useState(initialValue);
  const save = () => { if (value !== initialValue) onSave(definition, value); };
  const choices = definition.kind === 'boolean' ? ['true', 'false']
    : definition.kind === 'select' ? definition.options ?? [] : null;
  const caption = <><strong>{definition.label}</strong><code>{definition.path}</code></>;
  return <div className="provider-custom-field">
    <div className="provider-custom-choice">
      {choices ? <span>{caption}</span> : <label htmlFor={fieldId}>{caption}</label>}
      {choices ? <GlassOptionPicker disabled={removing} label={definition.label} value={value}
        options={[{ value: '', label: '—' }, ...choices.map(item => ({ value: item, label: item }))]}
        onChange={next => { setValue(next); onSave(definition, next); }} />
        : <input id={fieldId} disabled={removing} type={definition.kind === 'number' ? 'number' : 'text'} value={value}
          onChange={event => setValue(event.target.value)} onBlur={save} placeholder={definition.kind === 'json' ? '{"key":"value"}' : ''} />}
    </div>
    <button type="button" className="provider-custom-remove" disabled={removing} onMouseDown={event => event.preventDefault()} onClick={() => onRemove(definition)} aria-label={t('model.provider.customRemove')}>×</button>
  </div>;
}

const CUSTOM_KINDS: ProviderCustomParameterKind[] = ['string', 'number', 'boolean', 'select', 'json'];
const CUSTOM_KIND_LABELS = {
  string: 'model.provider.customType.string',
  number: 'model.provider.customType.number',
  boolean: 'model.provider.customType.boolean',
  select: 'model.provider.customType.select',
  json: 'model.provider.customType.json',
} as const;

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}
