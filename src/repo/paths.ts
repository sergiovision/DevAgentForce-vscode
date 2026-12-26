import * as path from 'node:path';

/**
 * Resolves `p` (relative to `root`, or absolute) and returns the path
 * relative to the repository root with forward slashes, or `null` when it
 * points outside the repository.
 */
export function relativeInRepo(root: string, p: string, pathApi: path.PlatformPath = path): string | null {
  if (!root || !p || p.includes('\0')) return null;
  const abs = pathApi.isAbsolute(p) ? pathApi.normalize(p) : pathApi.resolve(root, p);
  const rel = pathApi.relative(pathApi.normalize(root), abs);
  if (!rel || rel === '.') return null;
  if (rel === '..' || rel.startsWith(`..${pathApi.sep}`) || pathApi.isAbsolute(rel)) return null;
  // Never send Git internals.
  const first = rel.split(pathApi.sep)[0];
  if (first === '.git') return null;
  return rel.split(pathApi.sep).join('/');
}

export function isInside(root: string, p: string, pathApi: path.PlatformPath = path): boolean {
  if (!root || !p) return false;
  const rel = pathApi.relative(pathApi.normalize(root), pathApi.normalize(p));
  return rel === '' || (!rel.startsWith('..') && !pathApi.isAbsolute(rel));
}

/** Case-insensitive on Windows and macOS file systems. */
export function samePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  const n = (s: string) => {
    let v = path.normalize(s).replace(/[\\/]+$/, '');
    if (platform === 'win32' || platform === 'darwin') v = v.toLowerCase();
    return v;
  };
  return n(a) === n(b);
}
