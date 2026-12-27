import { createHash, randomBytes } from 'node:crypto';
import type { ApiClient } from '../api/client';
import { ApiError, OfflineError } from '../api/errors';

export function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function createVerifier(): string {
  return base64url(randomBytes(32));
}

export function challengeFor(verifier: string): string {
  return base64url(createHash('sha256').update(verifier, 'ascii').digest());
}

export type PairOutcome =
  | { kind: 'approved'; token: string }
  | { kind: 'denied' }
  | { kind: 'expired' }
  | { kind: 'cancelled' };

export interface PairOptions {
  clientName: string;
  onCode(code: string, approveUrl: string, expiresAt: string): void;
  signal: AbortSignal;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
  intervalMs?: number;
}

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });

/**
 * Runs the pairing flow: a random verifier, its challenge, the code for the
 * user, then a claim every 2 seconds until approved, denied or expired.
 * The token is returned to the caller and never shown or logged.
 */
export async function pair(client: ApiClient, opts: PairOptions): Promise<PairOutcome> {
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const interval = opts.intervalMs ?? 2_000;
  const verifier = createVerifier();
  const started = await client.startPairing(opts.clientName, challengeFor(verifier));
  opts.onCode(started.code, started.approve_url, started.expires_at);
  const expires = Date.parse(started.expires_at);
  let wait = interval;
  for (;;) {
    if (opts.signal.aborted) return { kind: 'cancelled' };
    await sleep(wait, opts.signal);
    wait = interval;
    if (opts.signal.aborted) return { kind: 'cancelled' };
    let r;
    try {
      r = await client.claimPairing(started.pair_id, verifier);
    } catch (err) {
      // A brief outage, a rate limit or a server error while waiting is not
      // fatal; the deadline still applies.
      if (Number.isFinite(expires) && now() > expires) return { kind: 'expired' };
      if (err instanceof OfflineError) continue;
      if (err instanceof ApiError && err.isTransient) {
        wait = Math.max(interval, err.retryAfterMs ?? 0);
        continue;
      }
      throw err;
    }
    if (r.status === 'approved') return { kind: 'approved', token: r.token };
    if (r.status === 'denied') return { kind: 'denied' };
    if (r.status === 'expired') return { kind: 'expired' };
    if (Number.isFinite(expires) && now() > expires + 5_000) return { kind: 'expired' };
  }
}
