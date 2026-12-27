import { promises as fs } from 'node:fs';
import * as vscode from 'vscode';
import { MIN_API_VERSION, MIN_SERVER_VERSION } from './api/compat';
import { SUPPORTED_API_VERSION } from './api/types';
import { Backend } from './backend/backend';
import type { ChatCore } from './chat/core';
import { ChatTabs, ChatViewProvider, TAB_TYPE, VIEW_ID, type CoreRegistry } from './chat/hosts';
import { createEnv, editorContext } from './chat/vscodeEnv';
import { SECTION, machineSettings } from './config';
import { Logger } from './log';
import { TokenStore } from './pairing/tokenStore';
import { RepoService } from './repo/service';
import { StatusBar } from './statusBar';

export interface TestingApi {
  cores(): ChatCore[];
  machineSettings: typeof machineSettings;
}

export function activate(context: vscode.ExtensionContext): { testing?: TestingApi } {
  const log = new Logger();
  const extensionVersion = String((context.extension.packageJSON as { version?: unknown }).version ?? '0.0.0');
  const cores = new Set<ChatCore>();
  const tokens = new TokenStore(context.secrets, () => {
    for (const c of cores) void c.credentialsChanged();
  });
  const backend = new Backend(tokens, log, context.logUri.fsPath);
  const repos = new RepoService(context.workspaceState);
  const status = new StatusBar();
  context.subscriptions.push(log, status);

  let active: ChatCore | undefined;
  const registry: CoreRegistry = {
    add: (c) => cores.add(c),
    remove: (c) => {
      cores.delete(c);
      if (active === c) active = undefined;
    },
    focused: (c) => {
      active = c;
    },
  };

  const showLogs = () => {
    log.info(`Launcher output, if DevAgentForce was started from VS Code: ${backend.launcherLogPath}`);
    log.show();
  };

  const tabsRef: { current?: ChatTabs } = {};
  const makeEnv = () =>
    createEnv({
      backend,
      tokens,
      repos,
      log,
      state: context.workspaceState,
      report: (id, a) => status.report(id, a),
      openInTab: (chatId, repoPath) => tabsRef.current?.open(chatId, repoPath),
      showLogs,
      extensionVersion,
      testMode: context.extensionMode === vscode.ExtensionMode.Test,
    });
  const view = new ChatViewProvider(context.extensionUri, makeEnv, registry);
  const tabs = new ChatTabs(context.extensionUri, makeEnv, registry, (p) => repos.isKnownPath(p));
  tabsRef.current = tabs;

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, view, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewPanelSerializer(TAB_TYPE, tabs),
  );

  const target = (): ChatCore | undefined => active ?? view.core;
  const focusView = async () => {
    await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
  };
  const refreshAll = (start: boolean) => {
    for (const c of cores) void c.refresh(start);
  };

  const cmd = (id: string, fn: (...args: unknown[]) => unknown) => context.subscriptions.push(vscode.commands.registerCommand(`devagentforce.${id}`, fn));
  cmd('openChat', focusView);
  cmd('newChat', async () => {
    if (!target()) await focusView();
    await target()?.startNewChat();
  });
  cmd('openInEditorTab', () => {
    const c = view.core;
    const s = c?.persistentState ?? {};
    tabs.open(s.chatId, s.repoPath);
  });
  cmd('stop', () => target()?.stopTurn());
  cmd('addToChat', async (arg?: unknown, all?: unknown) => {
    if (!target()) await focusView();
    const core = target();
    if (!core) return;
    const uris = Array.isArray(all) && all.length ? (all as vscode.Uri[]) : arg instanceof vscode.Uri ? [arg] : [];
    if (uris.length) {
      for (const u of uris) if (u.scheme === 'file') core.addContext(u.fsPath);
      return;
    }
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'file') return;
    const repo = core.persistentState.repoPath;
    if (!repo) {
      core.addContext(editor.document.uri.fsPath);
      return;
    }
    const ctx = await editorContext(repo, false);
    if (!ctx) {
      core.addContext(editor.document.uri.fsPath); // reports "outside the repository"
      return;
    }
    const extra: { kind: 'file' | 'selection'; startLine?: number; endLine?: number; text?: string } = { kind: ctx.kind };
    if (ctx.startLine) extra.startLine = ctx.startLine;
    if (ctx.endLine) extra.endLine = ctx.endLine;
    if (ctx.text !== undefined) extra.text = ctx.text;
    core.addContext(ctx.path, extra);
  });
  cmd('connect', async () => {
    if (!target()) await focusView();
    await target()?.handle({ type: 'action', action: 'connect' });
  });
  cmd('disconnect', async () => {
    // Cancel pairings first, so an approval arriving meanwhile cannot store a new token.
    for (const c of cores) c.stop();
    await tokens.clear();
    log.info('Disconnected: the editor token was removed from this machine.');
    for (const c of cores) void c.disconnect();
  });
  cmd('start', async () => {
    if (!target()) await focusView();
    const c = target();
    if (c) await c.refresh(true);
    else await backend.ensure({ start: vscode.workspace.isTrusted, onProgress: () => undefined });
  });
  cmd('showLogs', async () => {
    showLogs();
    try {
      await fs.stat(backend.launcherLogPath);
      await vscode.window.showTextDocument(vscode.Uri.file(backend.launcherLogPath), { preview: true, preserveFocus: true });
    } catch {
      /* nothing started from VS Code yet */
    }
  });

  let selTimer: ReturnType<typeof setTimeout> | undefined;
  const editorChanged = () => {
    if (selTimer) clearTimeout(selTimer);
    selTimer = setTimeout(() => {
      for (const c of cores) void c.updateAutoChip();
    }, 250);
  };
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(editorChanged),
    vscode.window.onDidChangeTextEditorSelection(editorChanged),
    vscode.window.onDidChangeWindowState((s) => {
      if (s.focused) for (const c of cores) void c.onFocus();
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => refreshAll(true)),
    vscode.workspace.onDidChangeWorkspaceFolders(() => refreshAll(false)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(`${SECTION}.url`) || e.affectsConfiguration(`${SECTION}.launcherPath`)) refreshAll(false);
      else if (e.affectsConfiguration(SECTION)) for (const c of cores) c.emitState();
    }),
    { dispose: () => cores.forEach((c) => c.dispose()) },
  );
  log.info(
    `DevAgentForce extension ${extensionVersion} activated. Works with DevAgentForce ${MIN_SERVER_VERSION} or newer, editor API ${MIN_API_VERSION}–${SUPPORTED_API_VERSION}.`,
  );
  // Hooks for the integration tests only; nothing is exported in normal use.
  return context.extensionMode === vscode.ExtensionMode.Test ? { testing: { cores: () => [...cores], machineSettings } } : {};
}

export function deactivate(): void {
  // Never stop DevAgentForce when VS Code closes.
}
