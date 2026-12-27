import { describe, expect, it } from 'vitest';
import { TokenStore } from '../../src/pairing/tokenStore';

const KEY = 'devagentforce.editorToken';
const stored = (token: string) => JSON.stringify({ origin: 'http://127.0.0.1:3200', token });

describe('TokenStore', () => {
  it('does not cache a value another window replaced while it was being read', async () => {
    let value = stored('old');
    let release: () => void = () => undefined;
    let fire: (e: { key: string }) => void = () => undefined;
    const secrets = {
      get: async () => {
        const v = value;
        await new Promise<void>((r) => (release = r));
        return v;
      },
      onDidChange: (cb: typeof fire) => {
        fire = cb;
        return { dispose() {} };
      },
    };
    let changes = 0;
    const s = new TokenStore(secrets as never, () => changes++);
    const first = s.get('http://127.0.0.1:3200');
    value = stored('new');
    fire({ key: KEY });
    release();
    await first;
    const second = s.get('http://127.0.0.1:3200');
    release();
    expect(await second).toBe('new');
    expect(changes).toBe(1);
  });
});
