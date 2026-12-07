import { validateRelayUrl } from './invite-utils';
import type { RelayStatus } from './types';

export interface RelayIncomingMsg {
  type: 'msg';
  to: string;
  msg_id: string;
  payload: string;
}

export type RelayOutgoingFrame =
  | { type: 'sub'; read_caps: string[] }
  | { type: 'unsub'; read_caps: string[] }
  | { type: 'pub'; to: string; msg_id: string; payload: string }
  | { type: 'ack'; mailbox_id: string; msg_id: string }
  | { type: 'ping' }
  | { type: 'pong' };

export type RelayIncomingFrame =
  | RelayIncomingMsg
  | { type: 'pub_ack'; msg_id: string }
  | { type: 'ping' }
  | { type: 'pong' }
  | { type: 'error'; message?: string };

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface RelayClientOptions {
  url: string;
  wsFactory?: WebSocketFactory;
  onStatusChange?: (status: RelayStatus) => void;
  onMessage?: (msg: RelayIncomingMsg) => void;
  onPubAck?: (msgId: string) => void;
  onConnected?: () => void;
  onDisconnected?: () => void;
  baseReconnectMs?: number;
  maxReconnectMs?: number;
  pingIntervalMs?: number;
}

const WS_OPEN = 1;

export class RelayClient {
  private url: string;
  private readonly wsFactory: WebSocketFactory;
  private readonly onStatusChange?: (status: RelayStatus) => void;
  private readonly onMessage?: (msg: RelayIncomingMsg) => void;
  private readonly onPubAck?: (msgId: string) => void;
  private readonly onConnected?: () => void;
  private readonly onDisconnected?: () => void;
  private readonly baseReconnectMs: number;
  private readonly maxReconnectMs: number;
  private readonly pingIntervalMs: number;

  private ws: WebSocketLike | null = null;
  private status: RelayStatus = 'disconnected';
  private shouldReconnect = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private subscribedCaps = new Set<string>();

  constructor(options: RelayClientOptions) {
    this.url = options.url;
    this.wsFactory = options.wsFactory ?? ((u) => new WebSocket(u) as unknown as WebSocketLike);
    this.onStatusChange = options.onStatusChange;
    this.onMessage = options.onMessage;
    this.onPubAck = options.onPubAck;
    this.onConnected = options.onConnected;
    this.onDisconnected = options.onDisconnected;
    this.baseReconnectMs = options.baseReconnectMs ?? 1000;
    this.maxReconnectMs = options.maxReconnectMs ?? 30000;
    this.pingIntervalMs = options.pingIntervalMs ?? 25000;
  }

  getStatus(): RelayStatus {
    return this.status;
  }

  getUrl(): string {
    return this.url;
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WS_OPEN;
  }

  setUrl(newUrl: string): void {
    const check = validateRelayUrl(newUrl);
    if (!check.valid || !check.normalized) {
      throw new Error(check.error ?? 'Invalid Relay URL.');
    }
    if (check.normalized === this.url) return;
    this.url = check.normalized;
    if (this.shouldReconnect) {
      this.disconnect();
      this.connect();
    }
  }

  connect(): void {
    this.shouldReconnect = true;
    this.clearReconnectTimer();
    if (this.ws && this.ws.readyState === WS_OPEN) return;

    this.setStatus('connecting');
    try {
      const socket = this.wsFactory(this.url);
      this.ws = socket;

      socket.onopen = () => {
        if (this.ws !== socket) return;
        this.reconnectAttempts = 0;
        this.setStatus('connected');
        this.startPingLoop();

        if (this.subscribedCaps.size > 0) {
          this.sendFrame({
            type: 'sub',
            read_caps: Array.from(this.subscribedCaps),
          });
        }
        this.onConnected?.();
      };

      socket.onmessage = (ev) => {
        if (this.ws !== socket) return;
        this.handleRawMessage(ev.data);
      };

      socket.onerror = () => {
        // Close handler manages state transition & backoff reconnect.
      };

      socket.onclose = () => {
        if (this.ws !== socket) return;
        this.ws = null;
        this.stopPingLoop();
        this.setStatus('disconnected');
        this.onDisconnected?.();
        if (this.shouldReconnect) {
          this.scheduleReconnect();
        }
      };
    } catch {
      this.setStatus('disconnected');
      this.onDisconnected?.();
      if (this.shouldReconnect) {
        this.scheduleReconnect();
      }
    }
  }

  disconnect(): void {
    this.shouldReconnect = false;
    this.clearReconnectTimer();
    this.stopPingLoop();
    const hadSocket = this.ws !== null;
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      try {
        socket.close(1000, 'client disconnect');
      } catch {
        // ignore close errors
      }
    }
    this.setStatus('disconnected');
    if (hadSocket) {
      this.onDisconnected?.();
    }
  }

  subscribe(readCaps: string[]): void {
    const added: string[] = [];
    for (const cap of readCaps) {
      if (cap && !this.subscribedCaps.has(cap)) {
        this.subscribedCaps.add(cap);
        added.push(cap);
      }
    }
    if (added.length > 0 && this.isConnected()) {
      this.sendFrame({ type: 'sub', read_caps: added });
    }
  }

  unsubscribe(readCaps: string[]): void {
    const removed: string[] = [];
    for (const cap of readCaps) {
      if (this.subscribedCaps.delete(cap)) {
        removed.push(cap);
      }
    }
    if (removed.length > 0 && this.isConnected()) {
      this.sendFrame({ type: 'unsub', read_caps: removed });
    }
  }

  clearSubscriptions(): void {
    this.subscribedCaps.clear();
  }

  publish(toMailboxHex: string, msgId: string, payloadB64: string): boolean {
    if (!this.isConnected()) return false;
    return this.sendFrame({
      type: 'pub',
      to: toMailboxHex,
      msg_id: msgId,
      payload: payloadB64,
    });
  }

  ack(mailboxIdHex: string, msgId: string): boolean {
    if (!this.isConnected()) return false;
    return this.sendFrame({
      type: 'ack',
      mailbox_id: mailboxIdHex,
      msg_id: msgId,
    });
  }

  private sendFrame(frame: RelayOutgoingFrame): boolean {
    if (!this.ws || this.ws.readyState !== WS_OPEN) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  private handleRawMessage(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let frame: RelayIncomingFrame;
    try {
      frame = JSON.parse(raw) as RelayIncomingFrame;
    } catch {
      return;
    }

    if (!frame || typeof frame !== 'object' || !('type' in frame)) return;

    if (frame.type === 'ping') {
      this.sendFrame({ type: 'pong' });
      return;
    }
    if (frame.type === 'pong') {
      return;
    }
    if (frame.type === 'pub_ack') {
      if (typeof frame.msg_id === 'string' && frame.msg_id.length > 0) {
        this.onPubAck?.(frame.msg_id);
      }
      return;
    }
    if (frame.type === 'error') {
      console.warn('[SEC9] relay error:', frame.message ?? 'unknown');
      return;
    }
    if (frame.type === 'msg') {
      if (
        typeof frame.to === 'string' &&
        typeof frame.msg_id === 'string' &&
        typeof frame.payload === 'string'
      ) {
        this.onMessage?.(frame);
      }
    }
  }

  computeBackoffMs(attempt: number, randomValue = Math.random()): number {
    const exp = Math.min(this.maxReconnectMs, this.baseReconnectMs * Math.pow(2, attempt));
    const jittered = exp * (0.75 + randomValue * 0.5);
    return Math.min(this.maxReconnectMs, Math.round(jittered));
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delay = this.computeBackoffMs(this.reconnectAttempts);
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldReconnect) {
        this.connect();
      }
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.pingTimer = setInterval(() => {
      if (this.isConnected()) {
        this.sendFrame({ type: 'ping' });
      }
    }, this.pingIntervalMs);
  }

  private stopPingLoop(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private setStatus(next: RelayStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.onStatusChange?.(next);
  }
}
