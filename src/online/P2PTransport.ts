import { joinRoom, type JsonValue, type MessageAction, type Room, type Unsubscribe } from '@trystero-p2p/mqtt';
import type { OnlineMessage } from './OnlineTypes';

export interface P2PTransport {
  connect(roomCode: string): Promise<void>;
  send(msg: OnlineMessage): void;
  onMessage(cb: (msg: OnlineMessage) => void): void;
  onPeerConnected(cb: (peerId: string) => void): void;
  onPeerDisconnected(cb: (peerId: string) => void): void;
  disconnect(): void;
}

const APP_ID = 'sumikawa-escape-p2p-v1';

const PUBLIC_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

/**
 * Trystero (MQTT公開ブローカーシグナリング + WebRTC DataChannel) を用いた完全0円P2Pトランスポート。
 */
export class TrysteroTransport implements P2PTransport {
  private room: Room | null = null;
  private msgAction: MessageAction<JsonValue> | null = null;
  private activePeerId: string | null = null;
  private messageCb: ((msg: OnlineMessage) => void) | null = null;
  private peerJoinCb: ((peerId: string) => void) | null = null;
  private peerLeaveCb: ((peerId: string) => void) | null = null;
  private unsubscribers: Unsubscribe[] = [];
  private disposed = false;

  public async connect(roomCode: string): Promise<void> {
    this.disconnect();
    this.disposed = false;

    const room = joinRoom(
      {
        appId: APP_ID,
        rtcConfig: { iceServers: PUBLIC_ICE_SERVERS },
      },
      `sumikawa-${roomCode}`
    );
    this.room = room;

    const action = room.makeAction<JsonValue>('game');
    this.msgAction = action;

    this.unsubscribers.push(
      room.onPeerJoin(({ peerId }) => {
        if (this.disposed) return;
        if (this.activePeerId && this.activePeerId !== peerId) {
          // 1vs1専用：既に対戦相手がいる場合は満室を伝えて無視する
          void action.send({ t: 'room_full' } as unknown as JsonValue, { target: peerId }).catch(() => {});
          return;
        }
        this.activePeerId = peerId;
        this.peerJoinCb?.(peerId);
      }),
      room.onPeerLeave(({ peerId }) => {
        if (this.disposed) return;
        if (this.activePeerId === peerId) {
          this.activePeerId = null;
          this.peerLeaveCb?.(peerId);
        }
      }),
      action.onMessage((data, { peerId }) => {
        if (this.disposed) return;
        const msg = data as unknown as OnlineMessage;
        if (msg?.t === 'room_full') {
          this.messageCb?.(msg);
          return;
        }
        if (this.activePeerId && this.activePeerId !== peerId) {
          return;
        }
        if (!this.activePeerId) {
          this.activePeerId = peerId;
        }
        this.messageCb?.(msg);
      })
    );
  }

  public send(msg: OnlineMessage): void {
    if (!this.msgAction || !this.activePeerId || this.disposed) return;
    void this.msgAction.send(msg as unknown as JsonValue, { target: this.activePeerId }).catch(() => {});
  }

  public onMessage(cb: (msg: OnlineMessage) => void): void {
    this.messageCb = cb;
  }

  public onPeerConnected(cb: (peerId: string) => void): void {
    this.peerJoinCb = cb;
  }

  public onPeerDisconnected(cb: (peerId: string) => void): void {
    this.peerLeaveCb = cb;
  }

  public disconnect(): void {
    this.disposed = true;
    for (const unsub of this.unsubscribers) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    this.unsubscribers = [];
    this.activePeerId = null;
    this.msgAction = null;
    if (this.room) {
      const r = this.room;
      this.room = null;
      void r.leave().catch(() => {});
    }
  }
}

/**
 * 自動テスト用のインメモリ双方向トランスポートペア。
 */
export class MockTransport implements P2PTransport {
  public partner: MockTransport | null = null;
  public readonly peerId: string;
  private connected = false;
  private roomCode = '';
  private messageCb: ((msg: OnlineMessage) => void) | null = null;
  private peerJoinCb: ((peerId: string) => void) | null = null;
  private peerLeaveCb: ((peerId: string) => void) | null = null;

  constructor(peerId: string) {
    this.peerId = peerId;
  }

  public async connect(roomCode: string): Promise<void> {
    this.roomCode = roomCode;
    this.connected = true;
    if (this.partner && this.partner.connected && this.partner.roomCode === roomCode) {
      const p = this.partner;
      this.peerJoinCb?.(p.peerId);
      p.peerJoinCb?.(this.peerId);
    }
  }

  public send(msg: OnlineMessage): void {
    if (!this.connected || !this.partner || !this.partner.connected) return;
    if (this.partner.roomCode !== this.roomCode) return;
    const cloned = JSON.parse(JSON.stringify(msg)) as OnlineMessage;
    this.partner.messageCb?.(cloned);
  }

  public onMessage(cb: (msg: OnlineMessage) => void): void {
    this.messageCb = cb;
  }

  public onPeerConnected(cb: (peerId: string) => void): void {
    this.peerJoinCb = cb;
  }

  public onPeerDisconnected(cb: (peerId: string) => void): void {
    this.peerLeaveCb = cb;
  }

  public disconnect(): void {
    const wasConnected = this.connected;
    this.connected = false;
    if (wasConnected && this.partner && this.partner.connected && this.partner.roomCode === this.roomCode) {
      this.partner.peerLeaveCb?.(this.peerId);
    }
  }
}

export function createMockTransportPair(): [MockTransport, MockTransport] {
  const a = new MockTransport('host-peer');
  const b = new MockTransport('guest-peer');
  a.partner = b;
  b.partner = a;
  return [a, b];
}
