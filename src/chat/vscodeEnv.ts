import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ApiClient } from '../api/client';
import { EXTENSION_RELEASES_URL, SERVER_DOWNLOAD_URL, type UpdateTarget } from '../api/compat';
import { isLoopbackUrl } from '../api/loopback';
import type { Backend } from '../backend/backend';
import { coreSettings } from '../config';
import type { Logger } from '../log';
import { pair } from '../pairing/pairing';
import type { TokenStore } from '../pairing/tokenStore';
import { hasChange, isIgnored, listFiles } from '../repo/git';
import { isInside, relativeInRepo } from '../repo/paths';
import type { RepoService } from '../repo/service';
import type { Activity, ChatEnv, ContextCandidate } from './core';

const MAX_SELECTION = 100_000;

export interface EnvDeps {
  backend: Backend;
  tokens: TokenStore;
  repos: RepoService;
  log: Logger;
  state: vscode.Memento;
  report(id: number, activity: Activity): void;
  openInTab(chatId: string | undefined, repoPath: string | undefined): void;
  showLogs(): void;
  /** This extension's version, from its package.json. */
  extensionVersion: string;
  /** Integration tests: do not open the approval page in the real browser. */
  testMode?: boolean;
}

export function unsupportedReason(): string | undefined {
  if (vscode.env.remoteName) {
    return 'Remote, WSL and container windows are not supported yet. Open the folder in a local VS Code window to chat with DevAgentForce.';
  }
  return undefined;
}

/** Reads the active editor as chat context: the selection if any, else the file. */
export async function editorContext(repoRoot: string, auto: boolean): Promise<ContextCandidate | undefined> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.scheme !== 'file') return undefined;
  const abs = editor.document.uri.fsPath;
  const rel = relativeInRepo(repoRoot, abs);
  if (!rel) return undefined;
  if (auto && (await isIgnored(repoRoot, rel))) return undefined;
  const sel = editor.selection;
  if (!sel.isEmpty) {
    const text = editor.document.getText(sel).slice(0, MAX_SELECTION);
    return { kind: 'selection', path: rel, startLine: sel.start.line + 1, endLine: sel.end.line + 1, text };
  }
  return { kind: 'file', path: rel };
}

let nextId = 1;

/** Messages already shown this session; every chat panel checks versions, the user hears it once. */
const notified = new Set<string>();

/** A notification that the extension or DevAgentForce needs an update, with a button to get it. */
export function notifyUpdate(target: UpdateTarget, message: string, testMode = false): void {
  if (notified.has(message)) return;
  notified.add(message);
  if (testMode) return;
  const get = target === 'extension' ? 'Update extension' : 'Download DevAgentForce';
  const url = target === 'extension' ? EXTENSION_RELEASES_URL : SERVER_DOWNLOAD_URL;
  void vscode.window.showWarningMessage(message, get, 'Retry').then((pick) => {
    if (pick === get) void vscode.env.openExternal(vscode.Uri.parse(url, true));
    if (pick === 'Retry') {
      notified.delete(message);
      void vscode.commands.executeCommand('devagentforce.start');
    }
  });
}

export function createEnv(deps: EnvDeps): ChatEnv {
  const id = nextId++;
  return {
    clientName: `VS Code on ${os.hostname()}`,
    extensionVersion: deps.extensionVersion,
    trusted: () => vscode.workspace.isTrusted,
    unsupportedReason,
    settings: coreSettings,
    backend: (opts) => deps.backend.ensure(opts),
    hasToken: async (client: ApiClient) => !!(await deps.tokens.get(client.origin)),
    pair: async (client, onCode, signal) => {
      deps.log.info('Pairing started.');
      const outcome = await pair(client, {
        clientName: `VS Code on ${os.hostname()}`,
        signal,
        onCode: (code, approveUrl) => {
          onCode(code, approveUrl);
          if (!deps.testMode && isLoopbackUrl(approveUrl)) void vscode.env.openExternal(vscode.Uri.parse(approveUrl, true));
        },
      });
      deps.log.info(`Pairing finished: ${outcome.kind}.`);
      if (outcome.kind === 'approved' && !signal.aborted) await deps.tokens.set(client.origin, outcome.token);
      return outcome;
    },
    forgetToken: () => deps.tokens.clear(),
    bind: (client, fixed) => deps.repos.bind(client, fixed),
    chooseFolder: (p) => deps.repos.choose(p),
    confirmAddFolder: async (p) => {
      const pick = await vscode.window.showWarningMessage(
        `Add "${path.basename(p)}" to DevAgentForce?`,
        {
          modal: true,
          detail: `Agents will be able to edit files and run commands in ${p}. Their changes stay uncommitted for you to review in Source Control.`,
        },
        'Add Folder',
      );
      return pick === 'Add Folder';
    },
    initRepo: async () => {
      await vscode.commands.executeCommand('git.init');
    },
    saveDirty: async (root) => {
      const dirty = vscode.workspace.textDocuments.filter((d) => d.isDirty && d.uri.scheme === 'file' && isInside(root, d.uri.fsPath));
      await Promise.all(dirty.map((d) => d.save()));
    },
    editorContext: (root) => editorContext(root, true),
    listFiles: (root) => listFiles(root),
    openChangedFile: async (root, rel) => {
      const uri = vscode.Uri.file(path.join(root, ...rel.split('/')));
      if (await hasChange(root, rel)) {
        try {
          await vscode.commands.executeCommand('git.openChange', uri);
          return;
        } catch {
          /* fall back to the file */
        }
      }
      try {
        await fs.stat(uri.fsPath);
        await vscode.window.showTextDocument(uri, { preview: true });
      } catch {
        void vscode.window.showInformationMessage(`${rel} no longer exists and has no change to show.`);
      }
    },
    openExternal: async (url) => {
      await vscode.env.openExternal(vscode.Uri.parse(url, true));
    },
    copy: (text) => Promise.resolve(vscode.env.clipboard.writeText(text)),
    showLogs: deps.showLogs,
    openInTab: deps.openInTab,
    storageGet: <T>(key: string) => deps.state.get<T>(`devagentforce.${key}`),
    storageSet: async (key, value) => {
      await deps.state.update(`devagentforce.${key}`, value);
    },
    report: (activity) => deps.report(id, activity),
    log: (line) => deps.log.info(line),
    notifyUpdate: (target, message) => notifyUpdate(target, message, deps.testMode),
  };
}
