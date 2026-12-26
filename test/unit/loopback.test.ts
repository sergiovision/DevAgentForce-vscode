import { describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../../src/api/client';
import { isLoopbackUrl, loopbackOrigin } from '../../src/api/loopback';
import { RoutesMissingError } from '../../src/api/errors';

describe('loopback URLs', () => {
  it.each([
    ['http://127.0.0.1:3200', 'http://127.0.0.1:3200'],
    ['http://localhost:3200/', 'http://localhost:3200'],
    ['http://[::1]:3200', 'http://[::1]:3200'],
    ['https://127.10.0.1', 'https://127.10.0.1'],
  ])('accepts %s', (url, origin) => {
    expect(loopbackOrigin(url)).toBe(origin);
  });

  it.each([
    'http://example.com:3200',
    'http://127.0.0.1.evil.com:3200',
    'http://user:pass@127.0.0.1:3200',
    'file:///etc/passwd',
    'ftp://127.0.0.1',
    'http://10.0.0.1:3200',
    'http://0.0.0.0:3200',
    'http://[::ffff:8.8.8.8]',
    'not a url',
  ])('rejects %s', (url) => {
    expect(isLoopbackUrl(url)).toBe(false);
  });

  it('the client refuses a non-loopback base URL', () => {
    expect(() => new ApiClient({ baseUrl: 'http://example.com' })).toThrow(/loopback/);
  });

  it('sends the token only to the loopback origin and never follows redirects', async () => {
    const fetch = vi.fn(async () => new Response('{"chats":[]}', { status: 200 }));
    const c = new ApiClient({ baseUrl: 'http://127.0.0.1:3200', token: async () => 'dfe_secret', fetch });
    await c.listChats(1);
    const call = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0].startsWith('http://127.0.0.1:3200/')).toBe(true);
    expect(call[1].redirect).toBe('error');
    expect((call[1].headers as Record<string, string>).Authorization).toBe('Bearer dfe_secret');
  });

  it('pairing routes carry no token', async () => {
    const fetch = vi.fn(async () => new Response('{"pair_id":"p","code":"C","approve_url":"http://127.0.0.1/x","expires_at":"2030-01-01T00:00:00Z"}', { status: 200 }));
    const c = new ApiClient({ baseUrl: 'http://127.0.0.1:3200', token: async () => 'dfe_secret', fetch });
    await c.startPairing('VS Code', 'x'.repeat(43));
    const call = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect((call[1].headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('a 404 without an error code means the editor routes are missing', async () => {
    const fetch = vi.fn(async () => new Response('<html>404</html>', { status: 404 }));
    const c = new ApiClient({ baseUrl: 'http://127.0.0.1:3200', token: async () => 't', fetch });
    await expect(c.status()).rejects.toBeInstanceOf(RoutesMissingError);
  });
});

describe('ids on the wire', () => {
  it('sends repo_id and profile_id as numbers, as DevAgentForce requires', async () => {
    const fetch = vi.fn(async () => new Response('{"chat":{"id":1}}', { status: 201 }));
    const c = new ApiClient({ baseUrl: 'http://127.0.0.1:3200', token: async () => 't', fetch });
    await c.createChat('7', { profile_id: '2' });
    await c.updateChat('1', { profile_id: '3', vendor: null });
    await c.updateChat('1', { title: 'x' });
    const bodies = fetch.mock.calls.map((call) => JSON.parse(String((call as unknown as [string, RequestInit])[1].body)) as Record<string, unknown>);
    expect(bodies[0]).toEqual({ repo_id: 7, profile_id: 2 });
    expect(bodies[1]).toEqual({ profile_id: 3, vendor: null });
    expect(bodies[2]).toEqual({ title: 'x' });
  });
});
