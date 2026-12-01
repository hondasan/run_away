import type { PlayerRole } from '../player/PlayerController';
import type { GameEventMarker, OnlineRule, OnlineWinReason, SpawnArea, TrailPoint } from '../types/map';

export type RoleAssignment = 'host_oni' | 'host_survivor' | 'random';
export type OniOrderMode = 'hunt' | 'defend_station' | 'regroup';

export const SURVIVAL_TIME_OPTIONS = [60, 120, 180, 300, 420, 600] as const;
export const ONLINE_AI_SURVIVOR_OPTIONS = [0, 4, 8, 12, 20, 30] as const;
export const MAX_ONLINE_ALLY_CHASERS = 12;
export const ONLINE_PULSE_COOLDOWN_SEC = 28;
export const ONLINE_PULSE_DURATION_SEC = 5.0;

export interface OnlineRoomConfig {
  rule: OnlineRule;
  timeLimitSec: number;
  area: SpawnArea;
  aiSurvivorCount: number;
  roleAssignment: RoleAssignment;
}

export const DEFAULT_ONLINE_CONFIG: OnlineRoomConfig = {
  rule: 'station',
  timeLimitSec: 180,
  area: 'random',
  aiSurvivorCount: 8,
  roleAssignment: 'host_oni',
};

export interface PlayerNetState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  spd: number;
  cr: 0 | 1;
  fl: 0 | 1;
  hd: 0 | 1;
  hs?: string;
  st: number;
  sn: number;
  wl: number;
}

export interface AiSurvivorSnap {
  id: number;
  v: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  spd: number;
  hd: 0 | 1;
  fl: 0 | 1;
  sn: 0 | 1;
}

export interface AiChaserSnap {
  id: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  spd: number;
  ch: 0 | 1;
  st: 0 | 1;
  al: 0 | 1;
  th: 0 | 1;
}

export interface SpawnTransform {
  x: number;
  z: number;
  yaw: number;
}

export type SkillReqMessage = {
  t: 'skill_req';
  kind: 'flash' | 'oni_teleport' | 'oni_pulse' | 'oni_beam' | 'oni_order';
  ox?: number;
  oy?: number;
  oz?: number;
  dx?: number;
  dy?: number;
  dz?: number;
};

export type SkillFxMessage = {
  t: 'skill_fx';
  kind:
    | 'beam'
    | 'flash'
    | 'teleport_exec'
    | 'warp_alert'
    | 'stun'
    | 'snare'
    | 'infect_ai'
    | 'escape_ai'
    | 'pulse_alert'
    | 'flash_hit_reward'
    | 'toast';
  ox?: number;
  oy?: number;
  oz?: number;
  ex?: number;
  ey?: number;
  ez?: number;
  yaw?: number;
  awakened?: boolean;
  dur?: number;
  target?: 'oni' | 'survivor' | 'all';
  tone?: 'danger' | 'safe' | 'flash';
  msg?: string;
};

export type OnlineMessage =
  | { t: 'hello'; name: string; isHost: boolean }
  | { t: 'room_full' }
  | { t: 'room_state'; hostName: string; guestName: string; config: OnlineRoomConfig; hostWins: number; guestWins: number }
  | {
      t: 'start_match';
      hostRole: PlayerRole;
      guestRole: PlayerRole;
      config: OnlineRoomConfig;
      hostSpawn: SpawnTransform;
      guestSpawn: SpawnTransform;
      survivorVariant: number;
      startAddrHost: string;
      startAddrGuest: string;
    }
  | {
      t: 'world_snap';
      el: number;
      rem: number;
      host: PlayerNetState;
      survs: AiSurvivorSnap[];
      fullSurvs: 0 | 1;
      chasers: AiChaserSnap[];
      oniLv: number;
      oniOrd: OniOrderMode;
      pulseRem: number;
      tpCd: number;
      pulseCd: number;
      beamCd: number;
      inf: number;
      esc: number;
      alive: number;
      gStun: number;
      gSnare: number;
      gWarp: number;
    }
  | { t: 'guest_state'; p: PlayerNetState }
  | SkillReqMessage
  | SkillFxMessage
  | {
      t: 'match_end';
      winner: 'oni' | 'survivor';
      reason: OnlineWinReason;
      elapsedSec: number;
      infectedCount: number;
      escapedCount: number;
      nearMissCount: number;
      hostWins: number;
      guestWins: number;
      hostTrail: TrailPoint[];
      guestTrail: TrailPoint[];
      chaserTrails: TrailPoint[][];
      survivorTrails: TrailPoint[][];
      eventMarkers: GameEventMarker[];
    }
  | { t: 'return_lobby' }
  | { t: 'ping'; ts: number }
  | { t: 'pong'; ts: number };

const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const NICKNAME_KEY = 'sumikawa_nickname_v1';

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function generateRoomCode(length = 6): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
  }
  return out;
}

export function normalizeRoomCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

export function parseRoomCodeFromUrl(search: string): string {
  try {
    const params = new URLSearchParams(search);
    const code = params.get('room');
    return code ? normalizeRoomCode(code) : '';
  } catch {
    return '';
  }
}

export function buildInviteUrl(roomCode: string, href?: string): string {
  const normalized = normalizeRoomCode(roomCode);
  const baseHref = href ?? (typeof window !== 'undefined' ? window.location.href : 'https://localhost/');
  const url = new URL(baseHref);
  url.searchParams.set('room', normalized);
  return url.toString();
}

export function sanitizeNickname(raw: string): string {
  const trimmed = raw.trim().replace(/[\r\n\t]/g, '');
  return trimmed.slice(0, 12) || 'プレイヤー';
}

export function loadNickname(): string {
  try {
    if (typeof localStorage === 'undefined') return 'プレイヤー';
    const saved = localStorage.getItem(NICKNAME_KEY);
    return saved ? sanitizeNickname(saved) : 'プレイヤー';
  } catch {
    return 'プレイヤー';
  }
}

export function saveNickname(name: string): string {
  const clean = sanitizeNickname(name);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(NICKNAME_KEY, clean);
    }
  } catch {
    // ignore
  }
  return clean;
}

export function formatSurvivalTimeLabel(sec: number): string {
  const mins = Math.round(sec / 60);
  return `${mins}分`;
}
