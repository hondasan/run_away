import type { PlayerRole } from '../player/PlayerController';
import type { OnlineRule, OnlineWinReason } from '../types/map';
import {
  DEFAULT_ONLINE_CONFIG,
  generateRoomCode,
  normalizeRoomCode,
  sanitizeNickname,
  type OnlineMessage,
  type OnlineRoomConfig,
  type RoleAssignment,
} from './OnlineTypes';
import { TrysteroTransport, type P2PTransport } from './P2PTransport';

export type OnlineSessionStatus = 'idle' | 'connecting' | 'lobby' | 'playing' | 'result' | 'error';

export interface OnlineSessionSnapshot {
  status: OnlineSessionStatus;
  isHost: boolean;
  roomCode: string;
  localName: string;
  remoteName: string;
  peerConnected: boolean;
  pingMs: number | null;
  config: OnlineRoomConfig;
  errorMessage: string;
}

export interface OnlineSessionCallbacks {
  onSnapshot?: (snap: OnlineSessionSnapshot) => void;
  onMessage?: (msg: OnlineMessage) => void;
  onDisconnectedDuringMatch?: (reason: string) => void;
}

const CONNECT_TIMEOUT_MS = 15000;
const HEARTBEAT_INTERVAL_MS = 3000;
const HEARTBEAT_TIMEOUT_MS = 10000;

export function resolveMatchRoles(
  assignment: RoleAssignment,
  previousHostRole?: PlayerRole,
  swapRoles = false
): { hostRole: PlayerRole; guestRole: PlayerRole } {
  let hostRole: PlayerRole;
  if (swapRoles && previousHostRole) {
    hostRole = previousHostRole === 'oni' ? 'survivor' : 'oni';
  } else if (assignment === 'host_oni') {
    hostRole = 'oni';
  } else if (assignment === 'host_survivor') {
    hostRole = 'survivor';
  } else {
    hostRole = Math.random() < 0.5 ? 'oni' : 'survivor';
  }
  return {
    hostRole,
    guestRole: hostRole === 'oni' ? 'survivor' : 'oni',
  };
}

export function evaluateOnlineMatchOutcome(params: {
  rule: OnlineRule;
  timeLimitSec: number;
  elapsedSec: number;
  survivorCaughtBy: null | 'oni' | 'ally';
  survivorAtStation: boolean;
  survivorHidden: boolean;
}): { winner: 'oni' | 'survivor'; reason: OnlineWinReason } | null {
  if (params.survivorCaughtBy === 'oni') {
    return { winner: 'oni', reason: 'caught_by_oni' };
  }
  if (params.survivorCaughtBy === 'ally') {
    return { winner: 'oni', reason: 'caught_by_ally' };
  }
  if (params.rule === 'station' && params.survivorAtStation && !params.survivorHidden) {
    return { winner: 'survivor', reason: 'escaped_station' };
  }
  if (params.rule === 'survival' && params.elapsedSec >= params.timeLimitSec) {
    return { winner: 'survivor', reason: 'survived_time' };
  }
  return null;
}

/**
 * 対人戦における呪縛ビームの人間逃走者への拘束秒数（Lv.4覚醒でも即死させず4.0秒拘束）。
 */
export function computeOniBeamHumanSnareSec(oniLevel: number): number {
  return oniLevel >= 4 ? 4.0 : 3.5;
}

export class OnlineSessionManager {
  private readonly transportFactory: () => P2PTransport;
  private readonly callbacks: OnlineSessionCallbacks;
  private transport: P2PTransport | null = null;

  private status: OnlineSessionStatus = 'idle';
  private isHost = false;
  private roomCode = '';
  private localName = 'プレイヤー';
  private remoteName = '';
  private peerConnected = false;
  private pingMs: number | null = null;
  private config: OnlineRoomConfig = { ...DEFAULT_ONLINE_CONFIG };
  private errorMessage = '';

  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastPongAt = 0;

  constructor(callbacks: OnlineSessionCallbacks = {}, transportFactory: () => P2PTransport = () => new TrysteroTransport()) {
    this.callbacks = callbacks;
    this.transportFactory = transportFactory;
  }

  public getSnapshot(): OnlineSessionSnapshot {
    return {
      status: this.status,
      isHost: this.isHost,
      roomCode: this.roomCode,
      localName: this.localName,
      remoteName: this.remoteName,
      peerConnected: this.peerConnected,
      pingMs: this.pingMs,
      config: { ...this.config },
      errorMessage: this.errorMessage,
    };
  }

  public async createRoom(nickname: string, initialConfig?: Partial<OnlineRoomConfig>): Promise<string> {
    this.cleanupSession();
    this.isHost = true;
    this.localName = sanitizeNickname(nickname);
    this.remoteName = '';
    this.roomCode = generateRoomCode(6);
    this.config = { ...DEFAULT_ONLINE_CONFIG, ...initialConfig };
    this.peerConnected = false;
    this.pingMs = null;
    this.errorMessage = '';
    this.status = 'lobby';

    await this.setupTransport(this.roomCode);
    this.emitSnapshot();
    return this.roomCode;
  }

  public async joinRoom(rawRoomCode: string, nickname: string): Promise<void> {
    const code = normalizeRoomCode(rawRoomCode);
    if (code.length < 4) {
      this.status = 'error';
      this.errorMessage = '合言葉は4文字以上で入力してください。';
      this.emitSnapshot();
      return;
    }

    this.cleanupSession();
    this.isHost = false;
    this.localName = sanitizeNickname(nickname);
    this.remoteName = '';
    this.roomCode = code;
    this.peerConnected = false;
    this.pingMs = null;
    this.errorMessage = '';
    this.status = 'connecting';
    this.emitSnapshot();

    await this.setupTransport(code);

    // ゲスト参加時は15秒以内にホストと同期できなければタイムアウトエラーにする
    this.connectTimer = setTimeout(() => {
      if (this.status === 'connecting') {
        this.cleanupTransportOnly();
        this.status = 'error';
        this.errorMessage =
          'ルームが見つからないか、P2P接続がタイムアウトしました。合言葉や回線（企業・学校Wi-Fi等）を確認してください。';
        this.emitSnapshot();
      }
    }, CONNECT_TIMEOUT_MS);
  }

  public updateConfig(patch: Partial<OnlineRoomConfig>): void {
    if (!this.isHost) return;
    this.config = { ...this.config, ...patch };
    if (this.peerConnected) {
      this.broadcastRoomState();
    }
    this.emitSnapshot();
  }

  public setPhase(status: OnlineSessionStatus): void {
    this.status = status;
    this.emitSnapshot();
  }

  public send(msg: OnlineMessage): void {
    this.transport?.send(msg);
  }

  public leaveRoom(): void {
    this.cleanupSession();
    this.status = 'idle';
    this.roomCode = '';
    this.remoteName = '';
    this.peerConnected = false;
    this.pingMs = null;
    this.errorMessage = '';
    this.emitSnapshot();
  }

  private async setupTransport(code: string): Promise<void> {
    const tr = this.transportFactory();
    this.transport = tr;

    tr.onPeerConnected(() => {
      this.peerConnected = true;
      this.lastPongAt = Date.now();
      this.startHeartbeat();
      tr.send({ t: 'hello', name: this.localName, isHost: this.isHost });
      if (this.isHost) {
        this.broadcastRoomState();
      }
      this.emitSnapshot();
    });

    tr.onPeerDisconnected(() => {
      const wasActiveMatch = this.status === 'playing' || this.status === 'result';
      this.stopHeartbeat();
      this.peerConnected = false;
      this.remoteName = '';
      this.pingMs = null;

      if (wasActiveMatch) {
        this.status = 'lobby';
        this.emitSnapshot();
        this.callbacks.onDisconnectedDuringMatch?.('相手との通信が切断されました。');
      } else if (!this.isHost && (this.status === 'connecting' || this.status === 'lobby')) {
        this.cleanupTransportOnly();
        this.status = 'error';
        this.errorMessage = 'ホストがルームを退出しました。';
        this.emitSnapshot();
      } else {
        this.emitSnapshot();
      }
    });

    tr.onMessage((msg) => {
      this.handleTransportMessage(msg);
    });

    await tr.connect(code);
  }

  private handleTransportMessage(msg: OnlineMessage): void {
    this.lastPongAt = Date.now();

    if (msg.t === 'ping') {
      this.transport?.send({ t: 'pong', ts: msg.ts });
      return;
    }
    if (msg.t === 'pong') {
      this.pingMs = Math.max(1, Date.now() - msg.ts);
      this.emitSnapshot();
      return;
    }

    if (msg.t === 'room_full') {
      this.cleanupSession();
      this.status = 'error';
      this.errorMessage = 'このルームは満員（1vs1）のため参加できません。';
      this.emitSnapshot();
      return;
    }

    if (msg.t === 'hello') {
      this.remoteName = sanitizeNickname(msg.name);
      this.peerConnected = true;
      if (this.isHost) {
        this.broadcastRoomState();
      }
      this.emitSnapshot();
      return;
    }

    if (msg.t === 'room_state' && !this.isHost) {
      if (this.connectTimer) {
        clearTimeout(this.connectTimer);
        this.connectTimer = null;
      }
      this.remoteName = sanitizeNickname(msg.hostName);
      this.config = { ...msg.config };
      this.peerConnected = true;
      if (this.status === 'connecting') {
        this.status = 'lobby';
      }
      this.emitSnapshot();
      return;
    }

    if (msg.t === 'start_match' && !this.isHost) {
      this.config = { ...msg.config };
      this.status = 'playing';
      this.emitSnapshot();
    } else if (msg.t === 'match_end' && !this.isHost) {
      this.status = 'result';
      this.emitSnapshot();
    } else if (msg.t === 'return_lobby' && !this.isHost) {
      this.status = 'lobby';
      this.emitSnapshot();
    }

    this.callbacks.onMessage?.(msg);
  }

  private broadcastRoomState(): void {
    if (!this.isHost) return;
    this.transport?.send({
      t: 'room_state',
      hostName: this.localName,
      guestName: this.remoteName || '参加待機中',
      config: { ...this.config },
    });
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.lastPongAt = Date.now();
    this.heartbeatTimer = setInterval(() => {
      if (!this.peerConnected) return;
      if (Date.now() - this.lastPongAt > HEARTBEAT_TIMEOUT_MS) {
        const wasMatch = this.status === 'playing' || this.status === 'result';
        this.stopHeartbeat();
        this.peerConnected = false;
        this.remoteName = '';
        this.pingMs = null;
        if (wasMatch) {
          this.status = 'lobby';
          this.emitSnapshot();
          this.callbacks.onDisconnectedDuringMatch?.('通信がタイムアウトして切断されました。');
        } else if (!this.isHost) {
          this.cleanupTransportOnly();
          this.status = 'error';
          this.errorMessage = 'ホストとの通信がタイムアウトしました。';
          this.emitSnapshot();
        } else {
          this.emitSnapshot();
        }
        return;
      }
      this.transport?.send({ t: 'ping', ts: Date.now() });
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private cleanupTransportOnly(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    this.stopHeartbeat();
    this.transport?.disconnect();
    this.transport = null;
  }

  private cleanupSession(): void {
    this.cleanupTransportOnly();
  }

  private emitSnapshot(): void {
    this.callbacks.onSnapshot?.(this.getSnapshot());
  }
}
