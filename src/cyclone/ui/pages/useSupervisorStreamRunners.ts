import { useCallback, useEffect } from 'react';
import type { Locale } from '../../../i18n/locale';
import { useSeatStreamRunners } from './useSeatStreamRunners';
import { supervisorStreamKey } from './supervisor-client';

export function useSupervisorStreamRunners(workshopId: string | null, visible: boolean, locale: Locale) {
  const finished = useCallback(() => undefined, []);
  const runners = useSeatStreamRunners(finished, locale);
  useEffect(() => {
    if (!visible || !workshopId) return;
    const key = supervisorStreamKey(workshopId);
    runners.foreground(key);
    return () => runners.background(key);
  }, [runners, visible, workshopId]);
  return runners;
}
