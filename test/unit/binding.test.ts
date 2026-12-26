import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { bindFolder, chooseFolder } from '../../src/repo/binding';
import { findGitRoot, rankFiles } from '../../src/repo/git';
import { relativeInRepo } from '../../src/repo/paths';
import { stripCredentials } from '../../src/repo/remote';

const root = mkdtempSync(path.join(tmpdir(), 'daf-bind-'));
const repo = path.join(root, 'my-app');
mkdirSync(path.join(repo, '.git'), { recursive: true });
mkdirSync(path.join(repo, 'packages', 'web'), { recursive: true });
const plain = path.join(root, 'plain');
mkdirSync(plain);
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('stripCredentials', () => {
  it.each([
    ['https://user:ghp_secret@github.com/o/r.git', 'https://github.com/o/r.git'],
    ['https://ghp_token@github.com/o/r.git', 'https://github.com/o/r.git'],
    ['https://github.com/o/r.git?token=x#frag', 'https://github.com/o/r.git'],
    ['ssh://git:pw@host:22/o/r.git', 'ssh://git@host:22/o/r.git'],
    ['git@github.com:o/r.git', 'git@github.com:o/r.git'],
    ['user:secret@host:o/r.git', 'host:o/r.git'],
  ])('%s', (input, out) => {
    expect(stripCredentials(input)).toBe(out);
  });
});

describe('bindFolder', () => {
  const remote = 'https://bob:tok@github.com/o/my-app.git';

  it('binds a known repository by path, sending the remote without credentials', async () => {
    const match = vi.fn(async () => ({ repo: { id: 7, name: 'my-app', path: repo }, hosted_match: null, git_root: repo }));
    const b = await bindFolder(repo, { findGitRoot, readRemote: async () => remote, match });
    expect(b).toEqual({ kind: 'bound', repo: { id: '7', name: 'my-app', path: repo } });
    expect(match).toHaveBeenCalledWith(repo, 'https://github.com/o/my-app.git');
  });

  it('a subfolder uses its parent repository', async () => {
    const match = vi.fn(async () => ({ repo: { id: 7, name: 'my-app', path: repo }, hosted_match: null, git_root: repo }));
    const b = await bindFolder(path.join(repo, 'packages', 'web'), { findGitRoot, readRemote: async () => undefined, match });
    expect(b.kind).toBe('bound');
    expect(match).toHaveBeenCalledWith(repo, undefined);
  });

  it('an unknown folder offers to add it; hosted-only names the hosted repository', async () => {
    const unknown = await bindFolder(repo, { findGitRoot, readRemote: async () => undefined, match: async () => ({ repo: null, hosted_match: null, git_root: repo }) });
    expect(unknown).toEqual({ kind: 'unknown', path: repo, hostedName: null });
    const hosted = await bindFolder(repo, { findGitRoot, readRemote: async () => remote, match: async () => ({ repo: null, hosted_match: { id: 3, name: 'o/my-app' }, git_root: repo }) });
    expect(hosted).toEqual({ kind: 'unknown', path: repo, hostedName: 'o/my-app' });
  });

  it('a folder outside Git is reported as not_git without asking the server', async () => {
    const match = vi.fn();
    expect(await bindFolder(plain, { findGitRoot, readRemote: async () => undefined, match })).toEqual({ kind: 'not_git', path: plain });
    expect(match).not.toHaveBeenCalled();
  });
});

describe('chooseFolder', () => {
  const a = { name: 'a', path: '/w/a' };
  const b = { name: 'b', path: '/w/b' };
  it('uses the only folder, the remembered one, or asks', () => {
    expect(chooseFolder([], undefined)).toBeNull();
    expect(chooseFolder([a], undefined)).toBe(a);
    expect(chooseFolder([a, b], '/w/b')).toBe(b);
    expect(chooseFolder([a, b], undefined)).toEqual({ pick: [a, b] });
    expect(chooseFolder([a, b], '/elsewhere')).toEqual({ pick: [a, b] });
  });
});

describe('relativeInRepo', () => {
  it('accepts paths inside the repository', () => {
    expect(relativeInRepo('/r', 'src/a.ts', path.posix)).toBe('src/a.ts');
    expect(relativeInRepo('/r', '/r/src/a.ts', path.posix)).toBe('src/a.ts');
    expect(relativeInRepo('C:\\r', 'C:\\r\\src\\a.ts', path.win32)).toBe('src/a.ts');
  });
  it.each(['../etc/passwd', '/etc/passwd', '/r/../etc/passwd', 'src/../../x', '/rr/x', '', '.git/config', '/r', 'a\0b'])('rejects %j', (p) => {
    expect(relativeInRepo('/r', p, path.posix)).toBeNull();
  });
  it('rejects other drives on Windows', () => {
    expect(relativeInRepo('C:\\r', 'D:\\r\\a.ts', path.win32)).toBeNull();
  });
});

describe('rankFiles', () => {
  it('ranks basename prefix over contains over path', () => {
    expect(rankFiles(['src/xapp.ts', 'app/z.ts', 'src/app.ts', 'lib/main.ts'], 'app')).toEqual(['src/app.ts', 'src/xapp.ts', 'app/z.ts']);
  });
});
