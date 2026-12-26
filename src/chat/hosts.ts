import * as vscode from 'vscode';
import type { HostToWebview } from '../shared/protocol';
import { ChatCore, type ChatEnv, type CoreInit } from './core';
import { nonce, panelHtml } from './html';

export const VIEW_ID = 'devagentforce.chatView';
export const TAB_TYPE = 'devagentforce.chatTab';

function webviewOptions(extensionUri: vscode.Uri): vscode.WebviewOptions {
  return {
    enableScripts: true,
    enableCommandUris: false,
    enableForms: false,
    localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist', 'webview')],
  };
}

function render(webview: vscode.Webview, extensionUri: vscode.Uri, title: string): string {
  const base = vscode.Uri.joinPath(extensionUri, 'dist', 'webview');
  return panelHtml({
    cspSource: webview.cspSource,
    scriptUri: webview.asWebviewUri(vscode.Uri.joinPath(base, 'main.js')).toString(),
    styleUri: webview.asWebviewUri(vscode.Uri.joinPath(base, 'main.css')).toString(),
    nonce: nonce(),
    title,
  });
}

/** Wires one webview to one ChatCore. */
function connect(webview: vscode.Webview, core: ChatCore, disposables: vscode.Disposable[]): void {
  core.attach((msg: HostToWebview) => {
    void webview.postMessage(msg);
  });
  disposables.push(webview.onDidReceiveMessage((m: unknown) => void core.handle(m)));
}

export interface CoreRegistry {
  add(core: ChatCore): void;
  remove(core: ChatCore): void;
  focused(core: ChatCore): void;
}

/** The chat in the secondary side bar. */
export class ChatViewProvider implements vscode.WebviewViewProvider {
  core: ChatCore | undefined;
  view: vscode.WebviewView | undefined;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly makeEnv: () => ChatEnv,
    private readonly registry: CoreRegistry,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const disposables: vscode.Disposable[] = [];
    this.core?.dispose();
    const core = new ChatCore(this.makeEnv(), { isTab: false });
    this.core = core;
    this.registry.add(core);
    view.webview.options = webviewOptions(this.extensionUri);
    view.webview.html = render(view.webview, this.extensionUri, 'DevAgentForce');
    connect(view.webview, core, disposables);
    disposables.push(
      view.onDidChangeVisibility(() => {
        if (view.visible) this.registry.focused(core);
      }),
    );
    view.onDidDispose(() => {
      this.registry.remove(core);
      core.dispose();
      if (this.core === core) this.core = undefined;
      disposables.forEach((d) => d.dispose());
    });
    this.registry.focused(core);
  }
}

/** Chats opened as editor tabs. Several can be open at once. */
export class ChatTabs implements vscode.WebviewPanelSerializer {
  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly makeEnv: () => ChatEnv,
    private readonly registry: CoreRegistry,
    private readonly isKnownPath: (p: string) => boolean,
  ) {}

  open(chatId: string | undefined, repoPath: string | undefined): void {
    const panel = vscode.window.createWebviewPanel(TAB_TYPE, 'DevAgentForce', vscode.ViewColumn.Active, {
      ...webviewOptions(this.extensionUri),
      retainContextWhenHidden: true,
    });
    this.wire(panel, { isTab: true, ...(chatId ? { chatId } : {}), ...(repoPath ? { repoPath } : {}) });
  }

  async deserializeWebviewPanel(panel: vscode.WebviewPanel, state: unknown): Promise<void> {
    const s = (state && typeof state === 'object' ? state : {}) as { chatId?: unknown; repoPath?: unknown };
    const init: CoreInit = { isTab: true };
    // Panel state is untrusted: keep only well-formed values inside an open folder.
    if (typeof s.chatId === 'string' && /^[\w.:-]{1,128}$/.test(s.chatId)) init.chatId = s.chatId;
    if (typeof s.repoPath === 'string' && this.isKnownPath(s.repoPath)) init.repoPath = s.repoPath;
    panel.webview.options = webviewOptions(this.extensionUri);
    this.wire(panel, init);
  }

  private wire(panel: vscode.WebviewPanel, init: CoreInit): void {
    const disposables: vscode.Disposable[] = [];
    const core = new ChatCore(this.makeEnv(), init);
    this.registry.add(core);
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'icon.png');
    panel.webview.html = render(panel.webview, this.extensionUri, 'DevAgentForce');
    connect(panel.webview, core, disposables);
    const retitle = setInterval(() => {
      const t = core.title;
      if (panel.title !== t) panel.title = t;
    }, 1_000);
    disposables.push(
      panel.onDidChangeViewState(() => {
        if (panel.active) this.registry.focused(core);
      }),
    );
    panel.onDidDispose(() => {
      clearInterval(retitle);
      this.registry.remove(core);
      core.dispose();
      disposables.forEach((d) => d.dispose());
    });
    this.registry.focused(core);
  }
}
