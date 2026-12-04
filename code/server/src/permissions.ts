import { ACE_NAME } from '@lib/shared';

const CONVAR_NAME = 'bcl_runcode_require_ace';

export const isConvarEnabled = (name: string, fallback: boolean): boolean => {
  const value = GetConvar(name, fallback ? 'true' : 'false')
    .trim()
    .toLowerCase();
  return value === 'true' || value === '1';
};

/** Whether the player may execute code (on the server or on their own client) from the in-game editor. */
export const canRunCode = (player: number | string): boolean => {
  if (!isConvarEnabled(CONVAR_NAME, true)) {
    return true;
  }
  return !!IsPlayerAceAllowed(player.toString(), ACE_NAME);
};
