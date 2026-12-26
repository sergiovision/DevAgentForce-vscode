/**
 * Removes credentials from a Git remote URL before it leaves the editor.
 * `https://user:token@host/x.git` → `https://host/x.git`. The scp form
 * `git@host:x.git` keeps its SSH user, which is not a secret.
 */
export function stripCredentials(remote: string): string {
  const r = remote.trim();
  if (!r) return r;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(r)) {
    try {
      const url = new URL(r);
      if (url.protocol === 'ssh:' || url.protocol === 'git+ssh:') {
        url.password = '';
      } else {
        url.username = '';
        url.password = '';
      }
      url.search = '';
      url.hash = '';
      return url.toString();
    } catch {
      // Fall through to the manual strip below.
      return r.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, '$1');
    }
  }
  // scp-like: [user@]host:path — drop anything that looks like user:password@
  return r.replace(/^[^@/:]+:[^@/]*@/, '');
}
