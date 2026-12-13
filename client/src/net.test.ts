import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientEvent, ServerEvent, WorldSnapshot } from '../../shared/types';

vi.mock('./ui/sfx', () => ({ alarm: vi.fn(), audioUnlocked: () => false, chirp: vi.fn(), cue: vi.fn() }));
vi.mock('./world/gongRunner', () => ({ gongForMerge: vi.fn(() => 'solo') }));
vi.mock('./notifications', () => ({ showDesktopNote: vi.fn() }));
vi.mock('./world/sky/useDayTime', () => ({ setReplayTime: vi.fn() }));

// No network: deliver browser lifecycle events explicitly, including callbacks from retired sockets.
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  sent: ClientEvent[] = [];
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (event: { data: string }) => void;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  send(text: string) {
    if (this.readyState !== FakeSocket.OPEN) throw new Error('Socket is not open');
    this.sent.push(JSON.parse(text));
  }

  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }

  close() {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.();
  }

  message(event: ServerEvent) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}

let net: typeof import('./net');
let store: typeof import('./store')['useStore'];
let stopReplay: typeof import('./replay')['stopReplay'];
let showDesktopNote: typeof import('./notifications')['showDesktopNote'];
const sockets = FakeSocket.instances;
const current = () => sockets[sockets.length - 1];

function snapshot(phoneReadAt: number, overrides: Partial<WorldSnapshot> = {}): ServerEvent {
  const s = store.getState();
  return {
    type: 'snapshot',
    data: {
      user: null, ghReady: true, demo: true, machinesRoot: '',
      settings: s.settings, repos: [], agents: [], qa: [], prPreviews: [], requests: [],
      ceo: s.ceo, messages: [], phoneReadAt, usage: s.usage, ops: s.ops,
      clis: [], voiceKeySet: false, voiceKeyHint: '', voiceCache: s.voiceCache,
      weather: s.weather, notifyChannels: s.notifyChannels, progress: s.progress, pong: {},
      ...overrides,
    },
  };
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers();
  sockets.length = 0;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('location', { protocol: 'http:', host: 'office.invalid', reload: vi.fn() });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
  const storage = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  ({ useStore: store } = await import('./store'));
  net = await import('./net');
  ({ stopReplay } = await import('./replay'));
  ({ showDesktopNote } = await import('./notifications'));
}, 30_000);

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('office WebSocket lifecycle', () => {
  it('backs off to eight seconds, resets after opening, and sends the current watch once per connection', () => {
    const subscribe = vi.spyOn(store, 'subscribe');
    net.connect();
    const first = current();
    expect(first.url).toBe('ws://office.invalid/ws');
    expect(store.getState().connected).toBe(false);
    expect(first.sent).toEqual([]);
    first.open();
    expect(store.getState().connected).toBe(true);
    expect(net.wsOpens()).toBe(1);
    expect(first.sent).toEqual([{ type: 'lines', floor: 0, agents: [], workers: false }]);
    first.message(snapshot(10));
    expect(store.getState().loaded).toBe(true);

    first.close();
    expect(store.getState().connected).toBe(false);
    expect(net.sendWs({ type: 'resync' })).toBe(false);
    store.setState({ floor: 2, overlay: { kind: 'terminal', agentId: 'ada' }, workersOpen: true });
    const delays = [500, 1000, 2000, 4000, 8000, 8000];
    for (const [attempt, delay] of delays.entries()) {
      const count = sockets.length;
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(delay - 1);
      expect(sockets).toHaveLength(count);
      vi.advanceTimersByTime(1);
      expect(sockets).toHaveLength(count + 1);
      expect(vi.getTimerCount()).toBe(0);
      if (attempt < delays.length - 1) current().close();
    }
    current().open();
    expect(net.wsOpens()).toBe(2);
    expect(current().sent).toEqual([{ type: 'lines', floor: 2, agents: ['ada'], workers: true }]);
    store.setState({ workersOpen: false });
    store.setState({ connected: true }); // unchanged watch
    expect(current().sent).toEqual([
      { type: 'lines', floor: 2, agents: ['ada'], workers: true },
      { type: 'lines', floor: 2, agents: ['ada'], workers: false },
    ]);
    current().close();
    vi.advanceTimersByTime(499);
    expect(sockets).toHaveLength(7);
    vi.advanceTimersByTime(1);
    current().open();
    expect(current().sent).toEqual([{ type: 'lines', floor: 2, agents: ['ada'], workers: false }]);
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for a fresh snapshot when replay stops offline, while live settings, notes and presence still flow', () => {
    net.connect();
    current().open();
    current().message(snapshot(10));
    store.getState().setReplaying(true);
    store.getState().apply(snapshot(20), 'seek');
    const settings = { ...store.getState().settings, companyName: 'Live office' };
    const note = { id: 'note', event: 'test' as const, title: 'Hello', body: 'Live note', at: 30, url: '/' };
    const visitors = [{ id: 'guest', name: 'Guest', color: '#ffffff', floor: 0 }];
    current().message(snapshot(30));
    current().message({ type: 'phoneRead', at: 40 });
    current().message({ type: 'settings', settings });
    current().message({ type: 'notify', note });
    expect(store.getState().phoneReadAt).toBe(20);
    expect(store.getState().settings).toEqual(settings);
    expect(showDesktopNote).toHaveBeenCalledExactlyOnceWith(note, settings.notify.channels.desktop !== false);

    current().close();
    stopReplay();
    expect(store.getState().replaying).toBe(false);
    expect(current().sent).not.toContainEqual({ type: 'resync' });
    vi.advanceTimersByTime(500);
    current().open();
    current().message({ type: 'phoneRead', at: 90 });
    current().message({ type: 'settings', settings: { ...settings, companyName: 'Reconnected office' } });
    current().message({ type: 'notify', note: { ...note, id: 'second' } });
    current().message({ type: 'visitors', you: 'me', visitors });
    expect(store.getState().phoneReadAt).toBe(20);
    expect(store.getState().settings.companyName).toBe('Reconnected office');
    expect(showDesktopNote).toHaveBeenCalledTimes(2);
    expect(showDesktopNote).toHaveBeenLastCalledWith({ ...note, id: 'second' }, settings.notify.channels.desktop !== false);
    expect(store.getState().visitors).toEqual(visitors);

    current().message(snapshot(50));
    expect(store.getState().phoneReadAt).toBe(50);
    current().message({ type: 'phoneRead', at: 60 });
    expect(store.getState().phoneReadAt).toBe(60);

    store.getState().setReplaying(true);
    stopReplay();
    expect(current().sent).toContainEqual({ type: 'resync' });
    current().message({ type: 'phoneRead', at: 100 });
    expect(store.getState().phoneReadAt).toBe(60);
    current().message(snapshot(70));
    expect(store.getState().phoneReadAt).toBe(70);
  });

  it('does not accumulate sockets or reconnect timers if connect is called again during a retry', () => {
    net.connect();
    net.connect();
    expect(sockets).toHaveLength(1);
    current().open();
    current().close();
    net.connect();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);
    current().open();
    net.connect();
    expect(sockets).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores obsolete socket callbacks after reconnect, including snapshots while resyncing', () => {
    net.connect();
    const first = current();
    first.open();
    first.message(snapshot(10));
    first.close();
    first.onclose?.();
    first.message(snapshot(999));
    expect(store.getState().phoneReadAt).toBe(10);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(500);
    const second = current();
    second.open();
    net.requestSnapshot();
    first.message(snapshot(999));
    expect(store.getState().phoneReadAt).toBe(10);
    second.message({ type: 'phoneRead', at: 888 });
    expect(store.getState().phoneReadAt).toBe(10);
    second.message(snapshot(20));
    const sent = second.sent.slice();
    first.onopen?.();
    first.onclose?.();
    expect(net.wsOpens()).toBe(2);
    expect(store.getState().connected).toBe(true);
    expect(store.getState().phoneReadAt).toBe(20);
    expect(second.sent).toEqual(sent);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the faster restart retry and reloads a new office commit only once', () => {
    net.connect();
    current().open();
    current().message(snapshot(10, { officeCommit: 'old' }));
    current().message({
      type: 'officeUpdate',
      officeUpdate: { state: 'updating', launcher: true, behind: 1, drainingSince: null, running: 0, detail: null },
    });
    current().close();
    expect(store.getState().restarting).toBe(true);
    const delays = [500, 1000, 2000, 2000];
    for (const [attempt, delay] of delays.entries()) {
      const count = sockets.length;
      vi.advanceTimersByTime(delay - 1);
      expect(sockets).toHaveLength(count);
      vi.advanceTimersByTime(1);
      expect(sockets).toHaveLength(count + 1);
      if (attempt < delays.length - 1) current().close();
    }
    current().open();
    current().message(snapshot(20, { officeCommit: 'new' }));
    expect(location.reload).toHaveBeenCalledTimes(1);
    expect(store.getState().phoneReadAt).toBe(10);
    current().message(snapshot(30, { officeCommit: 'new' }));
    expect(location.reload).toHaveBeenCalledTimes(1);
    expect(store.getState().phoneReadAt).toBe(30);
    expect(store.getState().restarting).toBe(false);
  });
});
