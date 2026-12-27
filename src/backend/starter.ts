import { launchCommand } from './discovery';

export type StartResult = { ok: true; /** Set when it answers on another address than the one asked for. */ url?: string } | { ok: false; reason: string };

export interface ChildLike {
  on(event: 'error', cb: (err: Error) => void): unknown;
  on(event: 'exit', cb: (code: number | null) => void): unknown;
  unref(): void;
}

export interface StarterDeps {
  platform: NodeJS.Platform;
  /** Spawns detached, with no shell. */
  spawn(command: string, args: string[]): ChildLike;
  ping(url: string): Promise<boolean>;
  /** Where it answers instead, when it started on another port than expected. */
  findElsewhere?(url: string): Promise<string | null>;
  /** Cross-window lock. Returns a release function, or null when another window holds it. */
  tryLock(): Promise<(() => Promise<void>) | null>;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(line: string): void;
  timeoutMs?: number;
  pollMs?: number;
}

/**
 * Starts DevAgentForce once, even with several windows asking at the same
 * time, and waits until it answers. Never stops it.
 */
export class Starter {
  private inflight: Promise<StartResult> | undefined;

  constructor(private readonly deps: StarterDeps) {}

  start(url: string, launcher: string, progress: (message: string) => void): Promise<StartResult> {
    this.inflight ??= this.run(url, launcher, progress).finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async run(url: string, launcher: string, progress: (message: string) => void): Promise<StartResult> {
    const d = this.deps;
    const timeout = d.timeoutMs ?? 90_000;
    const poll = d.pollMs ?? 1_000;
    const started = d.now();
    const release = await d.tryLock();
    let spawnError: string | undefined;
    let exitCode: number | null | undefined;
    try {
      if (release) {
        if (await d.ping(url)) return { ok: true };
        const { command, args } = launchCommand(launcher, d.platform);
        d.log(`Starting DevAgentForce: ${command} ${args.join(' ')}`);
        progress('Starting DevAgentForce…');
        try {
          const child = d.spawn(command, args);
          child.on('error', (err) => {
            spawnError = err.message;
          });
          child.on('exit', (code) => {
            exitCode = code;
          });
          child.unref();
        } catch (err) {
          spawnError = err instanceof Error ? err.message : String(err);
        }
      } else {
        d.log('Another VS Code window is starting DevAgentForce; waiting for it.');
        progress('Another window is starting DevAgentForce…');
      }
      for (;;) {
        if (await d.ping(url)) {
          d.log('DevAgentForce answers.');
          return { ok: true };
        }
        const elsewhere = await d.findElsewhere?.(url);
        if (elsewhere) {
          d.log(`DevAgentForce answers at ${elsewhere}.`);
          return { ok: true, url: elsewhere };
        }
        if (spawnError) return { ok: false, reason: `Could not run the launcher: ${spawnError}` };
        if (typeof exitCode === 'number' && exitCode !== 0) {
          return { ok: false, reason: `The launcher stopped with exit code ${exitCode}.` };
        }
        const elapsed = d.now() - started;
        if (elapsed >= timeout) {
          return { ok: false, reason: `DevAgentForce did not answer within ${Math.round(timeout / 1000)} seconds.` };
        }
        progress(`Starting DevAgentForce… ${Math.floor(elapsed / 1000)} s`);
        await d.sleep(poll);
      }
    } finally {
      if (release) await release();
    }
  }
}
