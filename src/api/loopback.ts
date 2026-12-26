/** Only loopback addresses are ever contacted, and the token only goes there. */

const LOOPBACK_V4 = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || LOOPBACK_V4.test(h);
}

/**
 * Returns the normalized origin (`http://127.0.0.1:3200`) of a loopback
 * http(s) URL, or `null` for anything else: other hosts, credentials in the
 * URL, other schemes.
 */
export function loopbackOrigin(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (!isLoopbackHost(url.hostname)) return null;
  return url.origin;
}

/** True when `raw` is an http(s) URL on a loopback host. */
export function isLoopbackUrl(raw: string): boolean {
  return loopbackOrigin(raw) !== null;
}
