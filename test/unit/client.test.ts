import { describe, expect, it } from 'vitest';
import { ApiClient } from '../../src/api/client';
import { OfflineError } from '../../src/api/errors';

const client = (res: () => Response) => new ApiClient({ baseUrl: 'http://127.0.0.1:1', token: async () => 't', fetch: async () => res() });

describe('ApiClient', () => {
  it('ping accepts DevAgentForce only, not whatever else answers on the port', async () => {
    expect(await client(() => Response.json({ web: { semver: '2.0.0' } })).ping()).toBe(true);
    expect(await client(() => new Response('<html>')).ping()).toBe(false);
    expect(await client(() => Response.json({ version: '1' })).ping()).toBe(false);
  });

  it('reports a connection lost in the middle of an answer as offline', async () => {
    const broken = () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) }), { status: 200 });
    await expect(client(broken).status()).rejects.toBeInstanceOf(OfflineError);
  });
});
