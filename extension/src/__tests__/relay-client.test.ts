import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RelayClient, type RelayIncomingMsg, type WebSocketLike } from '../core/relay-client';

class MockWebSocket implements WebSocketLike {
  readyState = 0; // CONNECTING
  sent: string[] = [];
  closed = false;

  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({});
  }

  simulateOpen(): void {
    this.readyState = 1; // OPEN
    this.onopen?.({});
  }

  simulateMessage(obj: unknown): void {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }

  simulateDrop(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
}

describe('RelayClient', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('frames sub, pub, ack, and responds to ping with pong', () => {
    const sockets: MockWebSocket[] = [];
    const received: RelayIncomingMsg[] = [];
    const onConnected = vi.fn();

    const client = new RelayClient({
      url: 'ws://localhost:8080/ws',
      wsFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      onMessage: (m) => received.push(m),
      onConnected,
    });

    client.subscribe(['aa'.repeat(32)]);
    client.connect();
    expect(sockets).toHaveLength(1);

    sockets[0].simulateOpen();
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sockets[0].sent[0])).toEqual({
      type: 'sub',
      read_caps: ['aa'.repeat(32)],
    });

    const pubOk = client.publish('bb'.repeat(32), 'msg-1', 'cGF5bG9hZA==');
    expect(pubOk).toBe(true);
    expect(JSON.parse(sockets[0].sent[1])).toEqual({
      type: 'pub',
      to: 'bb'.repeat(32),
      msg_id: 'msg-1',
      payload: 'cGF5bG9hZA==',
    });

    sockets[0].simulateMessage({ type: 'ping' });
    expect(JSON.parse(sockets[0].sent[2])).toEqual({ type: 'pong' });

    sockets[0].simulateMessage({
      type: 'msg',
      to: 'cc'.repeat(32),
      msg_id: 'in-1',
      payload: 'aW5jb21pbmc=',
    });
    expect(received).toHaveLength(1);
    expect(received[0].msg_id).toBe('in-1');

    client.ack('cc'.repeat(32), 'in-1');
    expect(JSON.parse(sockets[0].sent[3])).toEqual({
      type: 'ack',
      mailbox_id: 'cc'.repeat(32),
      msg_id: 'in-1',
    });

    client.disconnect();
  });

  it('reconnects with backoff and re-subscribes all read_caps', () => {
    const sockets: MockWebSocket[] = [];
    const client = new RelayClient({
      url: 'ws://localhost:8080/ws',
      wsFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      baseReconnectMs: 500,
      maxReconnectMs: 4000,
    });

    const cap1 = '11'.repeat(32);
    const cap2 = '22'.repeat(32);
    client.subscribe([cap1, cap2]);
    client.connect();
    sockets[0].simulateOpen();

    // Simulate relay restart / network drop
    sockets[0].simulateDrop();
    expect(client.getStatus()).toBe('disconnected');

    // Advance past backoff window
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);

    sockets[1].simulateOpen();
    expect(client.getStatus()).toBe('connected');

    const resub = JSON.parse(sockets[1].sent[0]) as { type: string; read_caps: string[] };
    expect(resub.type).toBe('sub');
    expect(resub.read_caps.sort()).toEqual([cap1, cap2]);

    client.disconnect();
  });

  it('computes bounded exponential backoff with jitter', () => {
    const client = new RelayClient({
      url: 'ws://localhost:8080/ws',
      baseReconnectMs: 1000,
      maxReconnectMs: 10000,
    });

    expect(client.computeBackoffMs(0, 0.5)).toBe(1000);
    expect(client.computeBackoffMs(1, 0.5)).toBe(2000);
    expect(client.computeBackoffMs(10, 1.0)).toBe(10000);
    expect(client.computeBackoffMs(0, 0.0)).toBe(750);
  });

  it('handles pub_ack frames, logs relay errors, and notifies onDisconnected', () => {
    const sockets: MockWebSocket[] = [];
    const onPubAck = vi.fn();
    const onDisconnected = vi.fn();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const client = new RelayClient({
      url: 'ws://localhost:8080/ws',
      wsFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s;
      },
      onPubAck,
      onDisconnected,
    });

    client.connect();
    sockets[0].simulateOpen();

    sockets[0].simulateMessage({ type: 'pub_ack', msg_id: 'outbox-42' });
    expect(onPubAck).toHaveBeenCalledWith('outbox-42');

    sockets[0].simulateMessage({ type: 'error', message: 'rate limit exceeded' });
    expect(warnSpy).toHaveBeenCalledWith('[SEC9] relay error:', 'rate limit exceeded');

    sockets[0].simulateDrop();
    expect(onDisconnected).toHaveBeenCalledTimes(1);

    warnSpy.mockRestore();
    client.disconnect();
  });

  it('validates relay URL in setUrl and rejects plaintext ws:// to remote hosts', () => {
    const client = new RelayClient({ url: 'ws://localhost:8080/ws' });

    expect(() => client.setUrl('ws://evil.example.com/ws')).toThrow(/Plaintext ws:\/\//);
    expect(() => client.setUrl('https://relay.example.com/ws')).toThrow(/wss:\/\//);

    client.setUrl('wss://relay.example.com/ws');
    expect(client.getUrl()).toBe('wss://relay.example.com/ws');

    client.setUrl('ws://127.0.0.1:9090/ws');
    expect(client.getUrl()).toBe('ws://127.0.0.1:9090/ws');
  });
});
