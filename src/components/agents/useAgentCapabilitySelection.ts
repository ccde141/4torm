import { useEffect, useRef, useState } from 'react';
import { getTools, type ToolDef } from '../../store/tools';
import { listSkills, readSkillFile } from '../../store/skills';
import type { AgentConfig, SkillMeta } from '../../types';
import { getDefaultSkillSelection, getInitialToolSelection, toolGrantsForSave } from './agent-tool-selection';
import { normalizeCapabilitySelection } from './agent-capability-groups';

export function useToolSelection(config: AgentConfig | undefined, isCreate: boolean, toolsTabOpen: boolean) {
  const [allTools, setAllTools] = useState<ToolDef[]>([]);
  const [catalogReady, setCatalogReady] = useState(false);
  const [catalogError, setCatalogError] = useState('');
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [savedGrants, setSavedGrants] = useState(() => ({ tools: config?.tools, toolMode: config?.toolMode }));
  const [draft, setCheckedTools] = useState<Set<string> | null>(null);
  const defaults = catalogReady
    ? normalizeCapabilitySelection(allTools, getInitialToolSelection(allTools, savedGrants.tools ?? [], savedGrants.toolMode, isCreate))
    : new Set(savedGrants.tools);
  const checkedTools = draft ?? defaults;
  const migratingGrants = catalogReady && savedGrants.toolMode !== 'all'
    && savedGrants.tools?.some(name => !defaults.has(name));
  const saveDraft = draft && catalogReady ? normalizeCapabilitySelection(allTools, draft) : draft;
  const toolGrants = toolGrantsForSave(savedGrants, saveDraft, isCreate || migratingGrants ? defaults : undefined);
  const usesAllTools = !draft && !isCreate && (savedGrants.toolMode === 'all'
    || (savedGrants.toolMode === undefined && !savedGrants.tools?.length));

  function markToolsSaved(config: AgentConfig) {
    setSavedGrants({ tools: config.tools, toolMode: config.toolMode });
    setCheckedTools(current => current === draft ? null : current);
  }

  useEffect(() => {
    let active = true;
    let request = 0;
    const refresh = () => {
      const current = ++request;
      getTools().then(tools => {
        if (!active || current !== request) return;
        setAllTools(tools);
        setCatalogReady(true);
        setCatalogError('');
      }).catch(error => {
        if (active && current === request) {
          setCatalogError(error instanceof Error ? error.message : String(error));
        }
      });
    };
    refresh();
    if (toolsTabOpen) {
      window.addEventListener('focus', refresh);
      document.addEventListener('visibilitychange', refreshOnVisible);
    }
    function refreshOnVisible() { if (!document.hidden) refresh(); }
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refreshOnVisible);
    };
  }, [toolsTabOpen, catalogRevision]);

  return { allTools, checkedTools, setCheckedTools, toolGrants, toolsChanged: draft !== null || Boolean(migratingGrants), markToolsSaved,
    usesAllTools, catalogReady, catalogError,
    retryCatalog: () => setCatalogRevision(revision => revision + 1) };
}

export function useSkillSelection(config: AgentConfig | undefined, isCreate: boolean) {
  const initial = useRef({ ids: config?.skills ?? [], isCreate });
  const [allSkills, setAllSkills] = useState<SkillMeta[]>([]);
  const [checkedSkills, setCheckedSkills] = useState<Set<string>>(
    () => new Set(config?.skills ?? []),
  );
  const [skillPreviews, setSkillPreviews] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    listSkills().then(skills => {
      if (!active) return;
      setAllSkills(skills);
      const seed = initial.current;
      setCheckedSkills(getDefaultSkillSelection(skills, seed.ids, seed.isCreate));
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const ids = [...checkedSkills];
    if (ids.length === 0) return;
    Promise.all(ids.map(async id => ({
      id,
      content: await readSkillFile(id, 'SKILL.md') || '(空)',
    }))).then(results => setSkillPreviews(Object.fromEntries(
      results.map(result => [result.id, result.content]),
    )));
  }, [checkedSkills]);

  return { allSkills, checkedSkills, setCheckedSkills, skillPreviews };
}
