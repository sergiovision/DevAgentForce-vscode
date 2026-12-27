import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiClient } from '../../src/api/client';
import { challengeFor, createVerifier, pair } from '../../src/pairing/pairing';
import { startMockServer, type MockDevAgentForce } from '../mock-server/server';

let mock: MockDevAgentForce | undefined;
afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

const fast = (ms: number, signal: AbortSignal) => new Promise<void>((r) => { const t = setTimeout(r, Math.min(ms, 5)); signal.addEventListener('abort', () => { clearTimeout(t); r(); }); });

describe('pairing', () => {
  it('creates a random verifier and its base64url SHA-256 challenge', () => {
    const v = createVerifier();
    expect(v).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(createVerifier()).not.toBe(v);
    const expected = createHash('sha256').update(v).digest('base64url');
    expect(challengeFor(v)).toBe(expected);
  });

  it('polls every 2 seconds until approved and returns the token', async () => {
    mock = await startMockServer();
    const client = new ApiClient({ baseUrl: mock.url });
    const waits: number[] = [];
    let code = '';
    let claims = 0;
    const result = await pair(client, {
      clientName: 'VS Code test',
      signal: new AbortController().signal,
      onCode: (c, url) => {
        code = c;
        expect(url).toContain('/connect/editor?pair=');
      },
      sleep: async (ms, s) => {
        waits.push(ms);
        if (++claims === 3) mock!.approveAll();
        await fast(ms, s);
      },
    });
    expect(code).toMatch(/^[0-9A-F]{6}$/);
    expect(waits.every((w) => w === 2000)).toBe(true);
    expect(result.kind).toBe('approved');
    if (result.kind === 'approved') expect(mock.tokens.has(result.token)).toBe(true);
  });

  it('keeps waiting through a rate limit and a server error', async () => {
    mock = await startMockServer({ autoApprove: true });
    const claim = /\/claim$/;
    mock.failNext(claim, 429, 1, { 'Retry-After': '7' });
    mock.failNext(claim, 503, 1);
    const waits: number[] = [];
    const r = await pair(new ApiClient({ baseUrl: mock.url }), {
      clientName: 'x',
      signal: new AbortController().signal,
      onCode: () => undefined,
      sleep: async (ms) => void waits.push(ms),
    });
    expect(r.kind).toBe('approved');
    expect(waits).toEqual([2_000, 7_000, 2_000]);
  });

  it('reports a denial', async () => {
    mock = await startMockServer();
    const client = new ApiClient({ baseUrl: mock.url });
    const r = await pair(client, {
      clientName: 'x',
      signal: new AbortController().signal,
      onCode: () => mock!.pairings.forEach((p) => (p.status = 'denied')),
      sleep: fast,
    });
    expect(r.kind).toBe('denied');
  });

  it('reports expiry', async () => {
    mock = await startMockServer();
    const client = new ApiClient({ baseUrl: mock.url });
    const r = await pair(client, {
      clientName: 'x',
      signal: new AbortController().signal,
      onCode: () => mock!.pairings.forEach((p) => (p.expires = Date.now() - 1)),
      sleep: fast,
    });
    expect(r.kind).toBe('expired');
  });

  it('can be cancelled', async () => {
    mock = await startMockServer();
    const client = new ApiClient({ baseUrl: mock.url });
    const ctrl = new AbortController();
    const r = await pair(client, { clientName: 'x', signal: ctrl.signal, onCode: () => ctrl.abort(), sleep: fast });
    expect(r.kind).toBe('cancelled');
  });
});
