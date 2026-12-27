import { describe, expect, it } from 'vitest';
import { checkCompatibility, compareVersions, MIN_SERVER_VERSION, parseVersion } from '../../src/api/compat';
import type { ClientStatus } from '../../src/api/types';

const status = (over: Partial<ClientStatus> = {}): ClientStatus => ({
  api_version: 1,
  version: MIN_SERVER_VERSION,
  edition: 'free',
  worker_ok: true,
  limits: { parallel_chats: 1 },
  features: { live_steering: false, subscription_billing: false, parallel_chats: false, named_profiles: false },
  upgrade_url: 'https://example.com',
  ...over,
});

describe('versions', () => {
  it('reads semver with prefixes and suffixes', () => {
    expect(parseVersion('2.0.278')).toEqual([2, 0, 278]);
    expect(parseVersion('v2.0.278-mock')).toEqual([2, 0, 278]);
    expect(parseVersion('2.0.278.production')).toEqual([2, 0, 278]);
    expect(parseVersion('')).toBeNull();
    expect(parseVersion(undefined)).toBeNull();
  });
  it('compares numerically, not as text', () => {
    expect(compareVersions('2.0.99', '2.0.278')).toBeLessThan(0);
    expect(compareVersions('2.1.0', '2.0.278')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('x', '1.0.0')).toBeNull();
  });
});

describe('checkCompatibility', () => {
  it('accepts a matching server', () => {
    expect(checkCompatibility(status(), '1.0.0')).toEqual({ ok: true });
  });
  it('asks for a newer extension when an old server speaks only a newer API', () => {
    const r = checkCompatibility(status({ api_version: 2 }), '1.0.0');
    expect(r).toMatchObject({ ok: false, update: 'extension' });
  });
  it('accepts a newer API when the server still serves this one', () => {
    expect(checkCompatibility(status({ api_version: 2, min_api_version: 1 }), '1.0.0')).toEqual({ ok: true });
  });
  it('asks for a newer extension when the server no longer serves this API', () => {
    expect(checkCompatibility(status({ api_version: 3, min_api_version: 2 }), '1.0.0')).toMatchObject({ ok: false, update: 'extension' });
  });
  it('asks for a newer server when its API is too old', () => {
    expect(checkCompatibility(status({ api_version: 0 }), '1.0.0')).toMatchObject({ ok: false, update: 'server' });
  });
  it('asks for a newer extension than the server minimum', () => {
    const r = checkCompatibility(status({ min_extension_version: '1.1.0' }), '1.0.9');
    expect(r).toMatchObject({ ok: false, update: 'extension' });
    expect(checkCompatibility(status({ min_extension_version: '1.1.0' }), '1.1.0')).toEqual({ ok: true });
  });
  it('asks for a newer server than the extension minimum', () => {
    const r = checkCompatibility(status({ version: '2.0.1' }), '1.0.0');
    expect(r).toMatchObject({ ok: false, update: 'server' });
    if (!r.ok) expect(r.message).toContain(MIN_SERVER_VERSION);
  });
  it('does not hold an unknown or development version against either side', () => {
    expect(checkCompatibility(status({ version: '' }), '1.0.0')).toEqual({ ok: true });
    expect(checkCompatibility(status({ version: '0.0.0' }), '1.0.0')).toEqual({ ok: true });
    expect(checkCompatibility(status({ min_extension_version: '1.1.0' }), 'dev')).toEqual({ ok: true });
  });
});
