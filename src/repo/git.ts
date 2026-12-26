import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

/** Walks up from `start` to the folder holding `.git` (a folder or a worktree file). */
export async function findGitRoot(start: string): Promise<string | null> {
  let dir = path.resolve(start);
  for (;;) {
    try {
      await fs.stat(path.join(dir, '.git'));
      return dir;
    } catch {
      /* keep walking */
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function git(cwd: string, args: string[], timeout = 5_000): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, ...args], { timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : -1) : 0;
      resolve({ code, stdout: String(stdout ?? '') });
    });
  });
}

export async function readOriginRemote(gitRoot: string): Promise<string | undefined> {
  const { code, stdout } = await git(gitRoot, ['config', '--get', 'remote.origin.url']);
  const v = stdout.trim();
  return code === 0 && v ? v : undefined;
}

/** True when Git ignores the file. Errors count as "not ignored" only when git is missing. */
export async function isIgnored(gitRoot: string, relPath: string): Promise<boolean> {
  const { code } = await git(gitRoot, ['check-ignore', '-q', '--', relPath]);
  return code === 0;
}

/** Tracked and untracked, not ignored, files of the repository (relative, forward slashes). */
export async function listFiles(gitRoot: string): Promise<string[]> {
  const { code, stdout } = await git(gitRoot, ['ls-files', '-co', '--exclude-standard', '-z'], 15_000);
  if (code !== 0) return [];
  return stdout.split('\0').filter(Boolean);
}

/** Whether the file has a change Git can show (modified, added, deleted). */
export async function hasChange(gitRoot: string, relPath: string): Promise<boolean> {
  const { code, stdout } = await git(gitRoot, ['status', '--porcelain', '--', relPath]);
  return code === 0 && stdout.trim().length > 0;
}

/** Ranks file paths for an `@` query: basename prefix, then basename contains, then path contains. */
export function rankFiles(files: string[], query: string, limit = 50): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return files.slice(0, limit);
  const scored: [number, string][] = [];
  for (const f of files) {
    const lower = f.toLowerCase();
    const base = lower.slice(lower.lastIndexOf('/') + 1);
    let score = -1;
    if (base.startsWith(q)) score = 0;
    else if (base.includes(q)) score = 1;
    else if (lower.includes(q)) score = 2;
    if (score >= 0) scored.push([score * 10_000 + Math.min(f.length, 9_999), f]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]));
  return scored.slice(0, limit).map((s) => s[1]);
}
