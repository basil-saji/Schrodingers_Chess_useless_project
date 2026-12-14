import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoomSync } from './roomSync';

afterEach(() => vi.useRealTimers());

describe('room sync', () => {
  it('does one subscription catch-up and zero scheduled fetches during healthy idle', async () => {
    vi.useFakeTimers();
    const refresh = vi.fn(async () => true);
    const sync = createRoomSync({ version: () => 0, refresh });
    sync.connected();
    await vi.advanceTimersByTimeAsync(900000);
    expect(refresh).toHaveBeenCalledTimes(1);
    sync.stop();
  });

  it('coalesces reordered notices and catches up after a notification arrives during a fetch', async () => {
    vi.useFakeTimers();
    let version = 1;
    let finish!: (ok: boolean) => void;
    const refresh = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve; }));
    const sync = createRoomSync({ version: () => version, refresh });
    sync.connected();
    await vi.advanceTimersByTimeAsync(0);
    sync.notify(3);
    sync.notify(2);
    sync.notify(3);
    version = 2;
    finish(true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(refresh).toHaveBeenCalledTimes(2);
    version = 3;
    finish(true);
    await vi.advanceTimersByTimeAsync(90000);
    expect(refresh).toHaveBeenCalledTimes(2);
    sync.stop();
  });

  it('backs off during disconnect and reconciles a dropped version after resume', async () => {
    vi.useFakeTimers();
    let version = 0;
    let server = 0;
    const refresh = vi.fn(async () => { version = server; return true; });
    const sync = createRoomSync({ version: () => version, refresh, random: () => 0.5 });
    sync.disconnected();
    await vi.advanceTimersByTimeAsync(6000);
    expect(refresh).toHaveBeenCalledTimes(2);
    sync.pause();
    server = 7;
    await vi.advanceTimersByTimeAsync(900000);
    expect(version).toBe(0);
    sync.resume();
    sync.connected();
    await vi.advanceTimersByTimeAsync(900000);
    expect(version).toBe(7);
    expect(refresh).toHaveBeenCalledTimes(3);
    sync.stop();
  });

  it('backs off forged notices that do not correspond to a server version', async () => {
    vi.useFakeTimers();
    const refresh = vi.fn(async () => true);
    const sync = createRoomSync({ version: () => 1, refresh });
    sync.connected();
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 60; i++) {
      sync.notify(100 + i);
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(refresh.mock.calls.length).toBeLessThanOrEqual(6);
    sync.stop();
  });
});
