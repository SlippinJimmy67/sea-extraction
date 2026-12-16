/** Assets preloaded behind the loading screen so the first frames of play never show placeholders. */
import type { AssetKey } from '../assets/manifest';

export const CHARACTER_KEYS = ['char_player', 'char_player_f'] as const satisfies readonly AssetKey[];
export const CRITICAL_ASSETS: AssetKey[] = [
  ...CHARACTER_KEYS, 'anim_ual', 'wpn_pipe_pistol',
  'boat_raft', 'boat_skiff', 'boat_trawler', 'boat_runner', 'boat_tug',
  'amb_waves_loop', 'amb_wind_loop', 'sfx_ui_click',
];
