import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultLaunchers, discover, launchCommand, type DiscoveryEnv } from '../../src/backend/discovery';
import { tryFileLock } from '../../src/backend/lock';
import { Starter, type ChildLike } from '../../src/backend/starter';

function env(over: Partial<DiscoveryEnv> & { files?: Record<string, string>; up?: string[] } = {}): DiscoveryEnv {
  const files = over.files ?? {};
  const up = new Set(over.up ?? []);
  return {
    platform: 'linux',
    home: '/home/u',
    readFile: async (p) => {
      if (p in files) return files[p]!;
      throw new Error('ENOENT');
    },
    isFile: async (p) => p in files,
    ping: async (u) => up.has(u),
    ...over,
  };
}

describe('discover', () => {
  it('uses the configured URL when it answers', async () => {
    expect(await discover('http://127.0.0.1:3200', '', env({ up: ['http://127.0.0.1:3200'] }))).toEqual({ kind: 'running', url: 'http://127.0.0.1:3200' });
  });

  it('never uses a non-loopback configured URL', async () => {
    const seen: string[] = [];
    await discover('http://evil.example:3200', '', env({ ping: async (u) => (seen.push(u), false) }));
    expect(seen.every((u) => u.startsWith('http://127.0.0.1'))).toBe(true);
  });

  it('reads the port and launcher from launcher.json', async () => {
    const e = env({
      files: { '/home/u/.devagentforce/run/launcher.json': JSON.stringify({ schema: 1, launcher: '/opt/daf/devagentforce', port: 3300, version: '2.0' }), '/opt/daf/devagentforce': '' },
      up: ['http://127.0.0.1:3300'],
    });
    expect(await discover('http://127.0.0.1:3200', '', e)).toEqual({ kind: 'running', url: 'http://127.0.0.1:3300' });
    const down = env({ files: { '/home/u/.devagentforce/run/launcher.json': JSON.stringify({ launcher: '/opt/daf/devagentforce', port: 3300 }), '/opt/daf/devagentforce': '' } });
    expect(await discover('http://127.0.0.1:3200', '', down)).toEqual({ kind: 'startable', url: 'http://127.0.0.1:3300', launcher: '/opt/daf/devagentforce' });
  });

  it('falls back to the default launchers per platform', async () => {
    const linux = '/home/u/.local/share/devagentforce/runtime/devagentforce';
    expect(await discover('http://127.0.0.1:3200', '', env({ files: { [linux]: '' } }))).toMatchObject({ kind: 'startable', launcher: linux });
    const app = '/Applications/DevAgentForce.app/Contents/Resources/runtime/devagentforce';
    expect(await discover('http://127.0.0.1:3200', '', env({ platform: 'darwin', files: { [app]: '' } }))).toMatchObject({ kind: 'startable', launcher: app });
    expect(defaultLaunchers({ platform: 'win32', home: 'C:\\Users\\u', localAppData: 'C:\\Users\\u\\AppData\\Local' })).toEqual([
      'C:\\Users\\u\\AppData\\Local\\DevAgentForce\\runtime\\devagentforce.ps1',
    ]);
  });

  it('prefers the launcherPath setting', async () => {
    const e = env({ files: { '/custom/daf': '', '/home/u/.local/share/devagentforce/runtime/devagentforce': '' } });
    expect(await discover('http://127.0.0.1:3200', '/custom/daf', e)).toMatchObject({ launcher: '/custom/daf' });
  });

  it('reports not installed', async () => {
    expect(await discover('http://127.0.0.1:3200', '', env())).toEqual({ kind: 'not_installed', url: 'http://127.0.0.1:3200' });
  });

  it('runs the launcher with start and no shell string', () => {
    expect(launchCommand('/x/devagentforce', 'linux')).toEqual({ command: '/x/devagentforce', args: ['start'] });
    const w = launchCommand('C:\\a b\\devagentforce.ps1', 'win32');
    expect(w.command).toBe('powershell.exe');
    expect(w.args.slice(-3)).toEqual(['-File', 'C:\\a b\\devagentforce.ps1', 'start']);
  });
});

function fakeChild(exitCode?: number, error?: string): ChildLike {
  const child: ChildLike = {
    on(event: string, cb: (arg: never) => void) {
      if (event === 'exit' && exitCode !== undefined) setTimeout(() => (cb as (c: number) => void)(exitCode), 1);
      if (event === 'error' && error) setTimeout(() => (cb as (e: Error) => void)(new Error(error)), 1);
      return child;
    },
    unref() {},
  } as ChildLike;
  return child;
}

describe('Starter', () => {
  const base = (over: Partial<ConstructorParameters<typeof Starter>[0]> = {}) => {
    let t = 0;
    let lock = false;
    return {
      platform: 'linux' as NodeJS.Platform,
      spawn: () => fakeChild(),
      ping: async () => false,
      tryLock: async () => {
        if (lock) return null;
        lock = true;
        return async () => {
          lock = false;
        };
      },
      sleep: async (ms: number) => {
        t += ms;
        await new Promise((r) => setTimeout(r, 0));
      },
      now: () => t,
      log: () => undefined,
      ...over,
    };
  };

  it('spawns once for concurrent callers and waits until it answers', async () => {
    let spawns = 0;
    let pings = 0;
    const s = new Starter(base({ spawn: () => (spawns++, fakeChild(0)), ping: async () => ++pings > 4 }));
    const progress: string[] = [];
    const [a, b] = await Promise.all([s.start('http://127.0.0.1:3200', '/x', (m) => progress.push(m)), s.start('http://127.0.0.1:3200', '/x', () => undefined)]);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(spawns).toBe(1);
    expect(progress.length).toBeGreaterThan(0);
  });

  it('does not spawn when another window holds the lock', async () => {
    let spawns = 0;
    let pings = 0;
    const s = new Starter(base({ spawn: () => (spawns++, fakeChild()), tryLock: async () => null, ping: async () => ++pings > 2 }));
    expect(await s.start('http://127.0.0.1:3200', '/x', () => undefined)).toEqual({ ok: true });
    expect(spawns).toBe(0);
  });

  it('finds DevAgentForce on the port it really started on', async () => {
    let polls = 0;
    const s = new Starter(base({ spawn: () => fakeChild(0), findElsewhere: async () => (++polls > 2 ? 'http://127.0.0.1:3400' : null) }));
    expect(await s.start('http://127.0.0.1:3200', '/x', () => undefined)).toEqual({ ok: true, url: 'http://127.0.0.1:3400' });
  });

  it('reports a spawn error, a failing exit code and a timeout', async () => {
    expect(await new Starter(base({ spawn: () => fakeChild(undefined, 'EACCES') })).start('u', '/x', () => undefined)).toEqual({ ok: false, reason: 'Could not run the launcher: EACCES' });
    expect(await new Starter(base({ spawn: () => fakeChild(3) })).start('u', '/x', () => undefined)).toEqual({ ok: false, reason: 'The launcher stopped with exit code 3.' });
    const r = await new Starter(base({ timeoutMs: 90_000 })).start('u', '/x', () => undefined);
    expect(r).toEqual({ ok: false, reason: 'DevAgentForce did not answer within 90 seconds.' });
  });
});

describe('tryFileLock', () => {
  it('lets one window hold the lock and recovers a stale one', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'daf-lock-'));
    const p = path.join(dir, 'start.lock');
    try {
      const release = await tryFileLock(p);
      expect(release).not.toBeNull();
      expect(await tryFileLock(p)).toBeNull();
      await release!();
      expect(await tryFileLock(p)).not.toBeNull();
      writeFileSync(p, '{}');
      expect(await tryFileLock(p, () => Date.now() + 200_000)).not.toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
