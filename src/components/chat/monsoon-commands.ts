import type { MessageKey } from '../../i18n/locale';

interface State {
  session: boolean;
  busy: boolean;
  compacting: boolean;
  images: boolean;
  history: boolean;
}

export function compactionUnavailable(state: State): MessageKey | undefined {
  if (!state.session) return 'chat.page.commandSession';
  if (state.compacting) return 'chat.page.commandCompacting';
  if (state.busy) return 'chat.page.commandBusy';
  if (state.images) return 'chat.page.commandImages';
  if (!state.history) return 'chat.page.commandEmpty';
}
