import { useCallback, useEffect, useState } from 'react';
import { getAllModels, getProviders, type ModelOption } from '../../llm';
import { getAgents } from '../../store/agent';
import { AGENTS_CHANGED_EVENT } from '../../store/agent-events';
import type { Agent } from '../../types';

export function useMonsoonCatalog(active: boolean, selectedAgent: Agent | null,
  setSelectedAgent: (agent: Agent | null) => void) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [catalog, setCatalog] = useState<{ models: ModelOption[]; providerIds: ReadonlySet<string> }>();
  const [selectedModel, setSelectedModel] = useState('');

  const refreshAgents = useCallback(async () => {
    const list = await getAgents();
    setAgents(list);
  }, []);
  const refreshModels = useCallback(async () => {
    const [models, providers] = await Promise.all([getAllModels(), getProviders()]);
    setCatalog({ models, providerIds: new Set(providers.map(provider => provider.id)) });
  }, []);

  useEffect(() => { if (active) void refreshModels(); }, [active, refreshModels]);
  useEffect(() => {
    if (!active) return;
    void refreshAgents();
    const changed = () => { void refreshAgents(); };
    window.addEventListener(AGENTS_CHANGED_EVENT, changed);
    const timer = setInterval(changed, 2000);
    return () => { clearInterval(timer); window.removeEventListener(AGENTS_CHANGED_EVENT, changed); };
  }, [active, refreshAgents]);
  useEffect(() => {
    if (!selectedAgent) return;
    const fresh = agents.find(agent => agent.id === selectedAgent.id);
    if (fresh?.model !== selectedAgent.model && fresh?.model
      && catalog?.models.some(model => model.key === fresh.model)) {
      setSelectedAgent(fresh);
    }
  }, [agents, selectedAgent, catalog, setSelectedAgent]);

  return { agents, models: catalog?.models ?? [], providerIds: catalog?.providerIds, selectedModel, setSelectedModel, refreshAgents };
}
