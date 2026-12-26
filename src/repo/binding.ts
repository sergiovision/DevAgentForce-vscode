import type { RepoMatch } from '../api/types';
import { stripCredentials } from './remote';
import { samePath } from './paths';

export type Binding =
  | { kind: 'none' }
  | { kind: 'pick'; folders: { name: string; path: string }[] }
  | { kind: 'not_git'; path: string }
  | { kind: 'unknown'; path: string; hostedName: string | null }
  | { kind: 'bound'; repo: { id: string; name: string; path: string } };

export interface Folder {
  name: string;
  path: string;
}

/** Which workspace folder to bind: the only one, the remembered one, or ask. */
export function chooseFolder(folders: Folder[], remembered: string | undefined): Folder | { pick: Folder[] } | null {
  if (folders.length === 0) return null;
  if (folders.length === 1) return folders[0]!;
  const hit = remembered ? folders.find((f) => samePath(f.path, remembered)) : undefined;
  return hit ?? { pick: folders };
}

export interface BindDeps {
  findGitRoot(p: string): Promise<string | null>;
  readRemote(gitRoot: string): Promise<string | undefined>;
  match(path: string, remote?: string): Promise<RepoMatch>;
}

/**
 * Binds a folder to a DevAgentForce repository. A subfolder uses the
 * repository that contains it; the remote goes out without credentials.
 */
export async function bindFolder(folderPath: string, deps: BindDeps): Promise<Binding> {
  const gitRoot = await deps.findGitRoot(folderPath);
  if (!gitRoot) return { kind: 'not_git', path: folderPath };
  const rawRemote = await deps.readRemote(gitRoot);
  const remote = rawRemote ? stripCredentials(rawRemote) : undefined;
  const m = await deps.match(gitRoot, remote);
  if (m.repo) {
    return { kind: 'bound', repo: { id: String(m.repo.id), name: m.repo.name, path: gitRoot } };
  }
  return { kind: 'unknown', path: m.git_root ?? gitRoot, hostedName: m.hosted_match?.name ?? null };
}
