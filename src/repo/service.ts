import * as vscode from 'vscode';
import type { ApiClient } from '../api/client';
import { bindFolder, chooseFolder, type Binding, type Folder } from './binding';
import { findGitRoot, readOriginRemote } from './git';
import { isInside, samePath } from './paths';

const KEY = 'devagentforce.boundFolder';

/** Binds the window (or a restored chat) to a DevAgentForce repository. */
export class RepoService {
  constructor(private readonly state: vscode.Memento) {}

  folders(): Folder[] {
    return (vscode.workspace.workspaceFolders ?? [])
      .filter((f) => f.uri.scheme === 'file')
      .map((f) => ({ name: f.name, path: f.uri.fsPath }));
  }

  /** A path restored from panel state is only used when it lies inside an open folder. */
  isKnownPath(p: string): boolean {
    return this.folders().some((f) => isInside(f.path, p) || isInside(p, f.path));
  }

  async bind(client: ApiClient, fixedPath: string | undefined): Promise<Binding> {
    const deps = {
      findGitRoot,
      readRemote: readOriginRemote,
      match: (path: string, remote?: string) => client.matchRepo(path, remote),
    };
    if (fixedPath && this.isKnownPath(fixedPath)) return bindFolder(fixedPath, deps);
    const choice = chooseFolder(this.folders(), this.state.get<string>(KEY));
    if (!choice) return { kind: 'none' };
    if ('pick' in choice) return { kind: 'pick', folders: choice.pick };
    return bindFolder(choice.path, deps);
  }

  async choose(p: string): Promise<void> {
    const f = this.folders().find((x) => samePath(x.path, p));
    if (f) await this.state.update(KEY, f.path);
  }
}
