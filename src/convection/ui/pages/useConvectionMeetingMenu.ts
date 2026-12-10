import { useState } from 'react';

type MeetingMenu = 'overview' | 'plan' | 'commands';

export function isConvectionCommandPrefix(input: string): boolean {
  const draft = input.trim();
  return draft.startsWith('/') && ['/compact', '/reset'].some(command => command.startsWith(draft));
}

export function useConvectionMeetingMenu(roomId: string | null, input: string, blocked: boolean, configurationPending = false) {
  const [state, setState] = useState<{ roomId: string | null; input: string; menu: MeetingMenu | null }>({
    roomId, input, menu: null,
  });
  let menu = state.menu;
  if (!roomId || state.roomId !== roomId) menu = null;
  else if (input !== state.input && !blocked && !configurationPending && isConvectionCommandPrefix(input)) menu = 'commands';
  else if ((blocked || (input !== state.input && isConvectionCommandPrefix(state.input))) && menu !== 'overview') {
    menu = null;
  } else if (configurationPending && menu === 'commands') menu = null;
  if (menu !== state.menu || input !== state.input || roomId !== state.roomId) setState({ roomId, input, menu });

  const changeMenu = (target: MeetingMenu, open: boolean) => {
    setState(current => {
      if (!roomId || current.roomId !== roomId || (!open && current.menu !== target)) return current;
      return { ...current, menu: open ? target : null };
    });
  };
  return { menu, changeMenu };
}
