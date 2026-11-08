// HDD-TODO #254 — supervised: exit only, no self-respawn; unsupervised: spawn as before.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const spawnMock = vi.fn(() => ({ on: vi.fn(), unref: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: spawnMock }));

describe('POST /api/system/restart', () => {
  let exitSpy: any;
  beforeEach(() => {
    vi.useFakeTimers();
    spawnMock.mockClear();
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  });
  afterEach(() => {
    vi.useRealTimers();
    exitSpy.mockRestore();
    delete process.env.ASHKEEPER_SUPERVISED;
  });

  it('GET returns the same boot id the POST reported (#255)', async () => {
    process.env.ASHKEEPER_SUPERVISED = '1';
    const { GET, POST } = await import('./restart.js');
    const post = await (await (POST as any)({})).json();
    expect(post.boot).toBeTruthy();
    expect((await (await (GET as any)({})).json()).boot).toBe(post.boot);
  });

  it('supervised: no spawn, exit(0) scheduled', async () => {
    process.env.ASHKEEPER_SUPERVISED = '1';
    const { POST } = await import('./restart.js');
    const res = await (POST as any)({});
    expect(res.status).toBe(200);
    expect(spawnMock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('unsupervised: spawns a replacement then exits', async () => {
    const { POST } = await import('./restart.js');
    await (POST as any)({});
    expect(spawnMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(300);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });
});
