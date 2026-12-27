import { randomUUID } from 'node:crypto';
import type { ApiClient } from '../api/client';
import { ApiError, OfflineError, RoutesMissingError } from '../api/errors';
import { isLoopbackUrl } from '../api/loopback';
import { ChatStream, type ConnectionState } from '../api/stream';
import { checkCompatibility, EXTENSION_RELEASES_URL, SERVER_DOWNLOAD_URL, type UpdateTarget } from '../api/compat';
import { type Chat, type ClientOptions, type ClientStatus, type ContextEntry, type StreamEvent } from '../api/types';
import type { PairOutcome } from '../pairing/pairing';
import type { Binding } from '../repo/binding';
import { rankFiles } from '../repo/git';
import { relativeInRepo } from '../repo/paths';
import {
  PRO_INFO,
  parseWebviewMessage,
  type Chip,
  type ChatView,
  type HostToWebview,
  type ModelSelection,
  type PendingMessage,
  type Phase,
  type PickerOption,
  type ProFeature,
  type UiState,
  type WebviewToHost,
} from '../shared/protocol';
import { Transcript } from './transcript';

export type BackendResult =
  | { kind: 'ready'; client: ApiClient }
  | { kind: 'not_installed' }
  | { kind: 'start_failed'; reason: string }
  | { kind: 'offline'; message: string };

export interface ContextCandidate {
  kind: 'file' | 'selection';
  /** Relative to the repository root, forward slashes. */
  path: string;
  startLine?: number;
  endLine?: number;
  text?: string;
}

export interface CoreSettings {
  autoStart: boolean;
  autoSave: boolean;
  attachOpenFile: boolean;
  sendWithModifierEnter: boolean;
}

export type Activity = 'offline' | 'connected' | 'working' | 'waiting' | 'idle';

/** Everything the chat needs from VS Code and the machine. Lets the core run in unit tests. */
export interface ChatEnv {
  readonly clientName: string;
  /** This extension's version, from its package.json. */
  readonly extensionVersion: string;
  trusted(): boolean;
  unsupportedReason(): string | undefined;
  settings(): CoreSettings;
  backend(opts: { start: boolean; onProgress(message: string): void }): Promise<BackendResult>;
  hasToken(client: ApiClient): Promise<boolean>;
  pair(client: ApiClient, onCode: (code: string, approveUrl: string) => void, signal: AbortSignal): Promise<PairOutcome>;
  forgetToken(): Promise<void>;
  bind(client: ApiClient, fixedRepoPath: string | undefined): Promise<Binding>;
  chooseFolder(path: string): Promise<void>;
  confirmAddFolder(path: string): Promise<boolean>;
  initRepo(path: string): Promise<void>;
  saveDirty(repoRoot: string): Promise<void>;
  /** The open file or selection, when it is inside the repository and not ignored by Git. */
  editorContext(repoRoot: string): Promise<ContextCandidate | undefined>;
  listFiles(repoRoot: string): Promise<string[]>;
  openChangedFile(repoRoot: string, relPath: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  copy(text: string): Promise<void>;
  showLogs(): void;
  openInTab(chatId: string | undefined, repoPath: string | undefined): void;
  storageGet<T>(key: string): T | undefined;
  storageSet(key: string, value: unknown): Promise<void>;
  report(activity: Activity): void;
  log(line: string): void;
  /** Tells the user, once per session, that the extension or DevAgentForce needs an update. */
  notifyUpdate(target: UpdateTarget, message: string): void;
}

export interface CoreInit {
  isTab: boolean;
  chatId?: string;
  repoPath?: string;
  /** Milliseconds before a failed load is tried again. */
  retryMs?: number;
}

/** How often a load is tried again when the server answers but is not ready. */
const MAX_LOAD_RETRIES = 10;

const NO_FEATURES: Record<ProFeature, boolean> = {
  subscription_billing: false,
  parallel_chats: false,
  live_steering: false,
  named_profiles: false,
};

interface ChipData extends ContextCandidate {
  id: string;
  auto: boolean;
}
interface ImageData {
  id: string;
  name: string;
  mime: string;
  bytes: Buffer;
}

function selectionKey(sel: ModelSelection): string {
  return sel.type === 'profile' ? `p:${sel.id}` : `m:${sel.vendor}/${sel.model}/${sel.billing}`;
}

export function buildPickerOptions(options: ClientOptions | null, status: ClientStatus | null): PickerOption[] {
  if (!options) return [];
  const f = status?.features ?? NO_FEATURES;
  const out: PickerOption[] = [];
  for (const p of options.profiles) {
    const sel: ModelSelection = { type: 'profile', id: String(p.id) };
    const locked = !p.is_default && !f.named_profiles;
    const opt: PickerOption = { key: selectionKey(sel), label: p.name, group: 'profile', selection: sel, disabled: false };
    if (locked) opt.locked = 'named_profiles';
    out.push(opt);
  }
  for (const m of options.models) {
    const sel: ModelSelection = { type: 'model', vendor: m.vendor, model: m.model, billing: m.billing };
    const opt: PickerOption = { key: selectionKey(sel), label: m.label || `${m.vendor} ${m.model}`, group: 'model', selection: sel, disabled: !m.available };
    if (!m.available) opt.reason = m.reason || 'Not available';
    if (m.billing === 'subscription' && !f.subscription_billing) opt.locked = 'subscription_billing';
    out.push(opt);
  }
  return out;
}

/**
 * One chat panel (sidebar or editor tab): talks to the API, owns the
 * transcript and stream, and sends the panel plain view state. The token
 * stays inside `ApiClient` and never reaches `post`.
 */
export class ChatCore {
  private post: ((msg: HostToWebview) => void) | undefined;
  private phase: Phase = { kind: 'loading', message: 'Looking for DevAgentForce…' };
  private client: ApiClient | undefined;
  private repo: { id: string; name: string; path: string } | null = null;
  private chat: Chat | null = null;
  private chats: Chat[] = [];
  /**
   * A chat created for a first message that then failed to send. There is no
   * delete API, so it is unselected and reused by the next first message
   * instead of creating another empty chat.
   */
  private emptyChat: Chat | undefined;
  /** The address the open stream connects to. */
  private streamOrigin: string | undefined;
  private readonly transcript = new Transcript();
  private stream: ChatStream | undefined;
  private connection: ConnectionState = 'closed';
  private status: ClientStatus | null = null;
  private options: ClientOptions | null = null;
  private selected: string | null = null;
  private readonly chips = new Map<string, ChipData>();
  private readonly images = new Map<string, ImageData>();
  private suppressedAuto: string | undefined;
  private pending: (PendingMessage & { itemId?: string })[] = [];
  private error: string | null = null;
  private notice: string | null = null;
  private unauthorized = false;
  private chatLimitHit = false;
  private pairAbort: AbortController | undefined;
  private approveUrl: string | undefined;
  private generation = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retries = 0;
  private readonly retryMs: number;
  private disposed = false;
  private fileCache: { at: number; root: string; files: string[] } | undefined;
  private fixedChatId: string | undefined;
  private fixedRepoPath: string | undefined;
  readonly isTab: boolean;

  constructor(
    private readonly env: ChatEnv,
    init: CoreInit,
  ) {
    this.isTab = init.isTab;
    this.retryMs = init.retryMs ?? 3_000;
    this.fixedChatId = init.chatId;
    this.fixedRepoPath = init.repoPath;
  }

  /** What a restored editor tab needs to find its chat again. */
  get persistentState(): { chatId?: string; repoPath?: string } {
    const out: { chatId?: string; repoPath?: string } = {};
    if (this.chat) out.chatId = String(this.chat.id);
    if (this.repo) out.repoPath = this.repo.path;
    return out;
  }

  get title(): string {
    return this.chat?.title || 'New chat';
  }

  get busy(): boolean {
    return !!this.chat && this.chat.status !== 'idle';
  }

  attach(post: (msg: HostToWebview) => void): void {
    this.post = post;
  }

  dispose(): void {
    this.disposed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.env.report('offline');
    this.pairAbort?.abort();
    this.stream?.dispose();
    this.stream = undefined;
    this.post = undefined;
  }

  // ---------------------------------------------------------------- panel I/O

  async handle(raw: unknown): Promise<void> {
    const msg = parseWebviewMessage(raw);
    if (!msg) {
      this.env.log('Ignored a malformed message from the chat panel.');
      return;
    }
    try {
      await this.dispatch(msg);
    } catch (err) {
      this.fail(err);
    }
  }

  private async dispatch(msg: WebviewToHost): Promise<void> {
    switch (msg.type) {
      case 'ready':
        this.emitAll();
        await this.refresh(this.env.settings().autoStart);
        return;
      case 'send':
        return this.send(msg.requestId, msg.text);
      case 'stop':
        return this.stopTurn();
      case 'draft':
        await this.env.storageSet(this.draftKey(), msg.text);
        return;
      case 'newChat':
        return this.newChat();
      case 'openChat':
        return this.openChat(msg.chatId);
      case 'renameChat':
        return this.rename(msg.chatId, msg.title);
      case 'openInDashboard':
        return this.openInDashboard(msg.chatId);
      case 'openInTab':
        this.env.openInTab(this.chat ? String(this.chat.id) : undefined, this.repo?.path);
        return;
      case 'selectModel':
        return this.selectModel(msg.key);
      case 'removeChip':
        this.removeChip(msg.id);
        return;
      case 'searchFiles':
        return this.searchFiles(msg.requestId, msg.query);
      case 'addFile':
        return this.addFileFromPanel(msg.path);
      case 'addImage':
        this.addImage(msg.name, msg.mime, msg.dataBase64);
        return;
      case 'openFile':
        return this.openFile(msg.path);
      case 'openLink':
        if (/^https?:\/\//i.test(msg.url)) await this.env.openExternal(msg.url);
        return;
      case 'copy':
        await this.env.copy(msg.text);
        return;
      case 'proInfo':
        this.notice = `${PRO_INFO[msg.feature]} This is a DevAgentForce Pro feature.`;
        this.emitState();
        return;
      case 'pickFolder':
        await this.env.chooseFolder(msg.path);
        await this.refresh(true);
        return;
      case 'action':
        return this.action(msg.action);
    }
  }

  private async action(a: Extract<WebviewToHost, { type: 'action' }>['action']): Promise<void> {
    switch (a) {
      case 'connect':
      case 'reconnect':
        return this.connect();
      case 'cancelPairing':
        this.pairAbort?.abort();
        return;
      case 'openApprove':
        if (this.approveUrl) await this.env.openExternal(this.approveUrl);
        return;
      case 'retryStart':
      case 'refresh':
        return this.refresh(true);
      case 'showLogs':
        this.env.showLogs();
        return;
      case 'install':
        await this.env.openExternal('https://capitaltools.app/devagentforce');
        return;
      case 'addFolder':
        return this.addFolder();
      case 'initRepo':
        if (this.phase.kind === 'not_git') {
          await this.env.initRepo(this.phase.path);
          await this.refresh(true);
        }
        return;
      case 'updateExtension':
        await this.env.openExternal(EXTENSION_RELEASES_URL);
        return;
      case 'updateServer':
        await this.env.openExternal(SERVER_DOWNLOAD_URL);
        return;
      case 'upgrade':
        if (this.status?.upgrade_url && /^https?:\/\//i.test(this.status.upgrade_url)) await this.env.openExternal(this.status.upgrade_url);
        return;
    }
  }

  // ---------------------------------------------------------------- lifecycle

  /** Finds or starts DevAgentForce, checks the connection and binds the repository. */
  async refresh(start: boolean): Promise<void> {
    // The pairing code stays on screen until the user decides; `connect`
    // refreshes afterwards.
    if (this.pairAbort) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const gen = ++this.generation;
    const stale = () => gen !== this.generation || this.disposed;
    this.error = null;

    const unsupported = this.env.unsupportedReason();
    if (unsupported) return this.setPhase({ kind: 'unsupported', message: unsupported });

    const canStart = start && this.env.trusted();
    const backend = await this.env.backend({
      start: canStart,
      onProgress: (message) => {
        if (!stale()) this.setPhase({ kind: 'starting', message });
      },
    });
    if (stale()) return;
    if (backend.kind === 'not_installed') return this.setPhase({ kind: 'not_installed' });
    if (backend.kind === 'start_failed') return this.setPhase({ kind: 'start_failed', reason: backend.reason });
    if (backend.kind === 'offline') {
      const message = this.env.trusted() ? backend.message : `${backend.message} Trust this workspace to start it from VS Code.`;
      return this.setPhase({ kind: 'offline', message });
    }
    this.client = backend.client;

    if (!(await this.env.hasToken(backend.client))) {
      if (stale()) return;
      this.unauthorized = false;
      this.stopStream();
      return this.setPhase({ kind: 'connect', reconnect: false });
    }
    try {
      await this.loadStatus();
      if (stale()) return;
      const compat = this.status ? checkCompatibility(this.status, this.env.extensionVersion) : { ok: true as const };
      if (!compat.ok) {
        this.stopStream();
        return this.needsUpdate(compat.update, compat.message);
      }
      this.options = await backend.client.options();
      if (stale()) return;
      const binding = await this.env.bind(backend.client, this.fixedRepoPath);
      if (stale()) return;
      if (binding.kind !== 'bound') {
        this.repo = null;
        this.stopStream();
        switch (binding.kind) {
          case 'none':
            return this.setPhase({ kind: 'no_folder' });
          case 'pick':
            return this.setPhase({ kind: 'pick_folder', folders: binding.folders });
          case 'not_git':
            return this.setPhase({ kind: 'not_git', path: binding.path });
          case 'unknown':
            return this.setPhase({ kind: 'unknown_repo', path: binding.path, hostedName: binding.hostedName });
        }
      }
      const repoChanged = this.repo?.id !== binding.repo.id;
      this.repo = binding.repo;
      this.fixedRepoPath ??= binding.repo.path;
      this.unauthorized = false;
      this.chats = await backend.client.listChats(binding.repo.id);
      if (stale()) return;
      if (repoChanged || !this.chat) await this.restoreChat();
      else if (!this.stream?.active || this.streamOrigin !== backend.client.origin) {
        // The stream ended (the editor was disconnected or revoked), or
        // DevAgentForce came back on another address, where the open stream
        // would keep retrying the old one.
        this.stopStream();
        this.openStream(this.chat);
      }
      if (stale()) return;
      this.retries = 0;
      this.setPhase({ kind: 'ready' });
      void this.updateAutoChip();
      this.post?.({ type: 'draft', text: this.env.storageGet<string>(this.draftKey()) ?? '' });
    } catch (err) {
      if (stale()) return;
      this.handleLoadError(err);
    }
  }

  private needsUpdate(target: UpdateTarget, message: string): void {
    this.env.log(`Version mismatch: ${message}`);
    this.env.notifyUpdate(target, message);
    this.setPhase({ kind: target === 'extension' ? 'update_extension' : 'update_server', message });
  }

  private handleLoadError(err: unknown): void {
    if (err instanceof RoutesMissingError) {
      return this.needsUpdate('server', 'This DevAgentForce does not have the editor routes yet. Update DevAgentForce to use it from VS Code.');
    }
    if (err instanceof ApiError && err.isUnauthorized) {
      this.unauthorized = true;
      return this.setPhase({ kind: 'connect', reconnect: true });
    }
    if (err instanceof OfflineError) return this.setPhase({ kind: 'offline', message: err.message });
    this.fail(err);
    // A panel that was not ready has nothing else to show, whatever it showed before.
    if (this.phase.kind !== 'ready') this.setPhase({ kind: 'offline', message: this.error ?? 'DevAgentForce did not answer.' });
    if (err instanceof ApiError && err.isTransient && this.retries < MAX_LOAD_RETRIES) {
      // The web tier answers before the worker does while DevAgentForce starts.
      this.retries++;
      this.retryTimer = setTimeout(() => void this.refresh(false), Math.max(this.retryMs, err.retryAfterMs ?? 0));
    }
  }

  /** This or another window stored or removed the editor token. */
  async credentialsChanged(): Promise<void> {
    if (this.disposed || !this.client) return;
    const connected = await this.env.hasToken(this.client);
    if (this.disposed) return;
    if (this.pairAbort) {
      // Another panel or window finished pairing: this code is no longer needed.
      if (!connected) return;
      this.pairAbort.abort();
      this.pairAbort = undefined;
      return this.refresh(false);
    }
    const waiting = this.unauthorized || this.phase.kind === 'connect' || this.phase.kind === 'pair_failed';
    if (connected === waiting) await this.refresh(false);
  }

  /** The user disconnected: stop pairing and streaming, and offer Connect. */
  async disconnect(): Promise<void> {
    this.stop();
    await this.refresh(false);
  }

  /** Cancels pairing, streaming and any refresh in flight, without refreshing. */
  stop(): void {
    this.pairAbort?.abort();
    this.pairAbort = undefined;
    this.generation++;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.stopStream();
  }

  private async loadStatus(): Promise<void> {
    if (!this.client) return;
    this.status = await this.client.status();
  }

  /** Called when the window gets focus: refresh the plan's limits and wake a sleeping stream. */
  async onFocus(): Promise<void> {
    if (this.phase.kind !== 'ready' || !this.client) {
      if (this.phase.kind === 'offline' || this.phase.kind === 'loading') await this.refresh(false);
      return;
    }
    try {
      await this.loadStatus();
      this.emitState();
    } catch (err) {
      if (err instanceof ApiError && err.isUnauthorized) this.markUnauthorized();
    }
    if (this.connection === 'offline' || this.connection === 'reconnecting') this.stream?.kick();
  }

  private async restoreChat(): Promise<void> {
    this.stopStream();
    this.transcript.clear();
    this.pending = [];
    this.chat = null;
    const wanted = this.fixedChatId ?? (this.isTab ? undefined : this.env.storageGet<string>(this.lastChatKey()));
    if (wanted) {
      const found = this.chats.find((c) => String(c.id) === wanted);
      if (found) this.chat = found;
      else if (this.fixedChatId && this.client) {
        try {
          const c = await this.client.getChat(wanted);
          if (this.repo && String(c.repo_id) === this.repo.id) this.chat = c;
        } catch {
          /* chat is gone */
        }
      }
    }
    this.selected = this.chat ? this.selectionFromChat(this.chat) : (this.env.storageGet<string>('model') ?? this.defaultSelection());
    this.emitTranscript();
    if (this.chat) this.openStream(this.chat);
  }

  private defaultSelection(): string | null {
    const def = this.options?.profiles.find((p) => p.is_default);
    return def ? `p:${def.id}` : null;
  }

  private selectionFromChat(c: Chat): string | null {
    if (c.profile_id !== null && c.profile_id !== undefined && c.profile_id !== '') return `p:${c.profile_id}`;
    if (c.vendor && c.model) return `m:${c.vendor}/${c.model}/${c.billing ?? ''}`;
    return this.defaultSelection();
  }

  // ---------------------------------------------------------------- connect

  private async connect(): Promise<void> {
    const asked = this.unauthorized || this.phase.kind === 'connect' || this.phase.kind === 'pair_failed' || this.phase.kind === 'pairing';
    if (!this.client || !asked) {
      // Nobody asked to pair yet: look first, the editor may be connected already.
      await this.refresh(true);
      if (!this.client || (this.phase as Phase).kind !== 'connect') return;
    } else if (!this.unauthorized && (await this.env.hasToken(this.client))) {
      // Another panel or window connected the editor meanwhile.
      this.pairAbort?.abort();
      this.pairAbort = undefined;
      return this.refresh(true);
    }
    this.pairAbort?.abort();
    const ctrl = new AbortController();
    this.pairAbort = ctrl;
    // An older refresh still waiting must not replace the code once it is shown.
    this.generation++;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    try {
      const outcome = await this.env.pair(
        this.client,
        (code, approveUrl) => {
          if (this.pairAbort !== ctrl) return;
          this.approveUrl = isLoopbackUrl(approveUrl) ? approveUrl : undefined;
          this.setPhase({ kind: 'pairing', code, approveUrl: this.approveUrl ?? '' });
        },
        ctrl.signal,
      );
      // A newer attempt or a disconnect took over; it owns the panel now.
      if (this.pairAbort !== ctrl) return;
      this.pairAbort = undefined;
      if (ctrl.signal.aborted || outcome.kind === 'cancelled') return this.setPhase({ kind: 'connect', reconnect: this.unauthorized });
      if (outcome.kind === 'denied') return this.setPhase({ kind: 'pair_failed', reason: 'The connection was denied in DevAgentForce.' });
      if (outcome.kind === 'expired') return this.setPhase({ kind: 'pair_failed', reason: 'The code expired before it was approved.' });
    } catch (err) {
      if (this.pairAbort !== ctrl) return;
      this.pairAbort = undefined;
      if (err instanceof RoutesMissingError) return this.handleLoadError(err);
      return this.setPhase({ kind: 'pair_failed', reason: err instanceof Error ? err.message : String(err) });
    }
    this.unauthorized = false;
    try {
      await this.refresh(true);
    } catch (err) {
      this.handleLoadError(err);
    }
  }

  private markUnauthorized(): void {
    this.unauthorized = true;
    this.error = 'DevAgentForce no longer accepts this editor. Reconnect to continue; your message is kept.';
    this.reportActivity();
    this.emitState();
  }

  // ---------------------------------------------------------------- repository

  private async addFolder(): Promise<void> {
    if (this.phase.kind !== 'unknown_repo' || !this.client) return;
    if (!this.env.trusted()) {
      this.error = 'Trust this workspace before adding it to DevAgentForce.';
      return this.emitState();
    }
    const p = this.phase.path;
    if (!(await this.env.confirmAddFolder(p))) return;
    try {
      await this.client.addRepo(p);
      await this.refresh(true);
    } catch (err) {
      this.fail(err);
    }
  }

  // ---------------------------------------------------------------- chats

  private async newChat(): Promise<void> {
    this.fixedChatId = undefined;
    this.stopStream();
    this.chat = null;
    this.transcript.clear();
    this.pending = [];
    this.error = null;
    this.notice = null;
    this.chatLimitHit = false;
    if (!this.isTab) await this.env.storageSet(this.lastChatKey(), undefined);
    this.selected = this.env.storageGet<string>('model') ?? this.defaultSelection();
    this.emitTranscript();
    this.emitState();
    this.post?.({ type: 'draft', text: this.env.storageGet<string>(this.draftKey()) ?? '' });
    this.post?.({ type: 'focusInput' });
  }

  /** Public for the New Chat command. */
  startNewChat(): Promise<void> {
    return this.newChat();
  }

  private async openChat(chatId: string): Promise<void> {
    if (!this.client || !this.repo) return;
    const c = this.chats.find((x) => String(x.id) === chatId) ?? (await this.client.getChat(chatId));
    if (String(c.repo_id) !== this.repo.id) {
      this.error = 'That chat belongs to another repository.';
      return this.emitState();
    }
    if (String(this.emptyChat?.id) === chatId) this.emptyChat = undefined;
    this.fixedChatId = this.isTab ? chatId : undefined;
    if (!this.isTab) await this.env.storageSet(this.lastChatKey(), chatId);
    this.stopStream();
    this.transcript.clear();
    this.pending = [];
    this.chat = c;
    this.selected = this.selectionFromChat(c);
    this.emitTranscript();
    this.openStream(c);
    this.emitState();
    this.post?.({ type: 'draft', text: this.env.storageGet<string>(this.draftKey()) ?? '' });
  }

  private async rename(chatId: string, title: string): Promise<void> {
    if (!this.client) return;
    const c = await this.client.updateChat(chatId, { title });
    this.replaceChat(c);
    this.emitState();
  }

  private async openInDashboard(chatId: string): Promise<void> {
    const c = this.chats.find((x) => String(x.id) === chatId) ?? (this.chat && String(this.chat.id) === chatId ? this.chat : null);
    if (c?.dashboard_url && isLoopbackUrl(c.dashboard_url)) await this.env.openExternal(c.dashboard_url);
  }

  private async selectModel(key: string): Promise<void> {
    const opt = buildPickerOptions(this.options, this.status).find((o) => o.key === key);
    if (!opt || opt.disabled) return;
    if (opt.locked) {
      this.notice = `${PRO_INFO[opt.locked]} This is a DevAgentForce Pro feature.`;
      return this.emitState();
    }
    this.selected = key;
    await this.env.storageSet('model', key);
    if (this.chat && this.client) {
      const c = await this.client.updateChat(this.chat.id, this.selectionBody(opt.selection));
      this.replaceChat(c);
    }
    this.emitState();
  }

  private selectionBody(sel: ModelSelection | undefined): { profile_id?: string | null; vendor?: string | null; model?: string | null; billing?: string | null } {
    if (!sel) return {};
    if (sel.type === 'profile') return { profile_id: sel.id, vendor: null, model: null, billing: null };
    return { profile_id: null, vendor: sel.vendor, model: sel.model, billing: sel.billing };
  }

  private replaceChat(c: Chat): void {
    const i = this.chats.findIndex((x) => String(x.id) === String(c.id));
    if (i >= 0) this.chats[i] = c;
    else this.chats.unshift(c);
    if (this.chat && String(this.chat.id) === String(c.id)) this.chat = c;
  }

  // ---------------------------------------------------------------- stream

  private openStream(c: Chat): void {
    if (!this.client) return;
    const stream = new ChatStream(this.client, c.id, {
      onEvent: (ev) => this.onStreamEvent(stream, ev),
      onConnected: () => {
        if (this.stream !== stream) return;
        this.transcript.resetLive();
        this.post?.({ type: 'liveReset' });
      },
      onConnection: (state) => {
        if (this.stream !== stream) return;
        this.connection = state;
        this.reportActivity();
        this.emitState();
      },
      onFatal: (err) => {
        if (this.stream !== stream) return;
        if (err.isUnauthorized) this.markUnauthorized();
        else if (err instanceof RoutesMissingError) this.handleLoadError(err);
        else this.fail(err);
      },
    }, { after: this.transcript.lastSeq });
    this.stream = stream;
    this.streamOrigin = this.client.origin;
    void stream.start();
  }

  private stopStream(): void {
    this.stream?.dispose();
    this.stream = undefined;
    this.connection = 'closed';
  }

  private onStreamEvent(stream: ChatStream, ev: StreamEvent): void {
    if (this.stream !== stream) return;
    switch (ev.kind) {
      case 'state': {
        const before = this.chat?.status;
        this.replaceChat(ev.chat);
        this.chat = ev.chat;
        if (ev.chat.status === 'idle') this.chatLimitHit = false;
        if (before !== ev.chat.status) this.reportActivity();
        this.emitState();
        return;
      }
      case 'item': {
        const view = this.transcript.upsert(ev.item);
        if (ev.item.type === 'user_message') {
          const before = this.pending.length;
          this.pending = this.pending.filter((p) => p.itemId !== ev.item.id);
          if (this.pending.length !== before) this.emitState();
        }
        this.post?.({ type: 'items', items: [view] });
        return;
      }
      case 'delta':
        if (this.transcript.delta(ev.delta)) this.post?.({ type: 'delta', itemId: ev.delta.item_id, field: ev.delta.field, text: ev.delta.text });
        return;
    }
  }

  // ---------------------------------------------------------------- send / stop

  private async send(requestId: number, rawText: string): Promise<void> {
    const text = rawText.trim();
    const reply = (ok: boolean, error?: string) => this.post?.({ type: 'sendResult', requestId, ok, ...(error ? { error } : {}) });
    if (!text && this.images.size === 0) return reply(false, 'Type a message first.');
    if (!this.env.trusted()) return reply(false, 'Trust this workspace to send messages: agents edit files and run commands in it.');
    if (this.phase.kind !== 'ready' || !this.client || !this.repo) {
      await this.refresh(true);
      if (this.phase.kind !== 'ready' || !this.client || !this.repo) return reply(false, 'DevAgentForce is not ready yet.');
    }
    if (this.unauthorized) return reply(false, 'Reconnect to DevAgentForce first. Your message is kept.');
    const client = this.client;
    const repo = this.repo;
    const localId = randomUUID();
    const pending: PendingMessage & { itemId?: string } = { localId, text, state: 'sending' };
    let created: Chat | undefined;
    try {
      if (!this.chat) {
        const opt = buildPickerOptions(this.options, this.status).find((o) => o.key === this.selected && !o.locked && !o.disabled);
        const selection = this.selectionBody(opt?.selection);
        const reuse = this.emptyChat && String(this.emptyChat.repo_id) === String(repo.id) ? this.emptyChat : undefined;
        this.emptyChat = undefined;
        const c = reuse ? await client.updateChat(reuse.id, selection) : await client.createChat(repo.id, selection, text);
        created = c;
        this.chats = this.chats.filter((x) => String(x.id) !== String(c.id));
        this.chats.unshift(c);
        this.chat = c;
        if (this.isTab) this.fixedChatId = String(c.id);
        else await this.env.storageSet(this.lastChatKey(), String(c.id));
        this.openStream(c);
      }
      const chat = this.chat;
      if (this.env.settings().autoSave) await this.env.saveDirty(repo.path);

      const context: ContextEntry[] = [];
      for (const chip of this.chips.values()) {
        const rel = relativeInRepo(repo.path, chip.path);
        if (!rel) continue;
        const e: ContextEntry = { kind: chip.kind, path: rel };
        if (chip.kind === 'selection') {
          if (chip.startLine) e.start_line = chip.startLine;
          if (chip.endLine) e.end_line = chip.endLine;
          if (chip.text !== undefined) e.text = chip.text;
        }
        context.push(e);
      }
      this.pending.push(pending);
      this.emitState();
      const attachmentIds: string[] = [];
      for (const img of this.images.values()) {
        const up = await client.uploadAttachment(chat.id, img.name, img.mime, img.bytes);
        attachmentIds.push(up.attachment_id);
      }
      const body = { client_message_id: localId, text, ...(context.length ? { context } : {}), ...(attachmentIds.length ? { attachment_ids: attachmentIds } : {}) };
      let res;
      for (let attempt = 0; ; attempt++) {
        try {
          res = await client.sendMessage(chat.id, body);
          break;
        } catch (err) {
          // Same client_message_id on retry: the server keeps one message.
          if (err instanceof OfflineError && attempt < 2) {
            await new Promise((r) => setTimeout(r, 1_000 * (attempt + 1)));
            continue;
          }
          throw err;
        }
      }
      pending.state = res.delivery;
      pending.itemId = res.item_id;
      if (this.transcript.get(res.item_id)) this.pending = this.pending.filter((p) => p !== pending);
      for (const [id, chip] of this.chips) if (!chip.auto) this.chips.delete(id);
      this.images.clear();
      this.error = null;
      await this.env.storageSet(this.draftKey(), '');
      this.emitState();
      reply(true);
    } catch (err) {
      this.pending = this.pending.filter((p) => p !== pending);
      const message = this.describeSendError(err);
      if (created) await this.dropEmptyChat(created);
      this.emitState();
      reply(false, message);
    }
  }

  /** Undoes the selection of a chat created for a first message that failed, if nothing reached it. */
  private async dropEmptyChat(c: Chat): Promise<void> {
    if (this.chat !== c || this.transcript.size > 0) return;
    this.stopStream();
    this.chat = null;
    this.chats = this.chats.filter((x) => x !== c);
    this.emptyChat = c;
    if (this.isTab) this.fixedChatId = undefined;
    else await this.env.storageSet(this.lastChatKey(), undefined);
    this.emitTranscript();
  }

  private describeSendError(err: unknown): string {
    if (err instanceof ApiError) {
      if (err.isUnauthorized) {
        this.markUnauthorized();
        return 'DevAgentForce no longer accepts this editor. Reconnect; your message is kept.';
      }
      if (err.code === 'chat_limit' || err.code === 'pro_required') {
        if (err.code === 'chat_limit') this.chatLimitHit = true;
        void this.loadStatus().then(() => this.emitState(), () => undefined);
        this.notice = err.code === 'chat_limit' ? 'DevAgentForce Pro can run several chats at once.' : null;
      }
      return err.hint ? `${err.message} ${err.hint}` : err.message;
    }
    if (err instanceof OfflineError) return 'DevAgentForce is not reachable. Your message is kept; try again when it is back.';
    return err instanceof Error ? err.message : String(err);
  }

  async stopTurn(): Promise<void> {
    if (!this.chat || !this.client) return;
    try {
      await this.client.stop(this.chat.id);
    } catch (err) {
      this.fail(err);
    }
  }

  // ---------------------------------------------------------------- context

  /** Explicit "Add to DevAgentForce Chat". Ignored files are allowed here, outside paths never. */
  addContext(absPathOrRel: string, extra?: Omit<ContextCandidate, 'path' | 'kind'> & { kind?: 'file' | 'selection' }): boolean {
    if (!this.repo) {
      this.error = 'Open a chat for a repository first.';
      this.emitState();
      return false;
    }
    const rel = relativeInRepo(this.repo.path, absPathOrRel);
    if (!rel) {
      this.error = 'Only files inside the bound repository can be added.';
      this.emitState();
      return false;
    }
    const id = `c${randomUUID().slice(0, 8)}`;
    const chip: ChipData = { id, kind: extra?.kind ?? 'file', path: rel, auto: false };
    if (extra?.startLine) chip.startLine = extra.startLine;
    if (extra?.endLine) chip.endLine = extra.endLine;
    if (extra?.text !== undefined) chip.text = extra.text;
    this.chips.set(id, chip);
    this.emitState();
    this.post?.({ type: 'focusInput' });
    return true;
  }

  private async addFileFromPanel(p: string): Promise<void> {
    this.addContext(p);
  }

  private removeChip(id: string): void {
    const chip = this.chips.get(id);
    if (chip) {
      if (chip.auto) this.suppressedAuto = this.autoKey(chip);
      this.chips.delete(id);
    }
    this.images.delete(id);
    this.emitState();
  }

  private addImage(name: string, mime: string, dataBase64: string): void {
    const bytes = Buffer.from(dataBase64, 'base64');
    if (bytes.length === 0 || bytes.length > 10 * 1024 * 1024) {
      this.error = 'Images can be up to 10 MB.';
      return this.emitState();
    }
    const safeName = name.replace(/[^\w.\- ]+/g, '_').slice(0, 100) || 'image';
    const id = `i${randomUUID().slice(0, 8)}`;
    this.images.set(id, { id, name: safeName, mime, bytes });
    this.emitState();
  }

  private autoKey(c: ContextCandidate): string {
    return `${c.kind}:${c.path}:${c.startLine ?? ''}:${c.endLine ?? ''}`;
  }

  /** Keeps the automatic chip in line with the open editor. */
  async updateAutoChip(): Promise<void> {
    if (!this.repo) return;
    let candidate: ContextCandidate | undefined;
    if (this.env.settings().attachOpenFile) candidate = await this.env.editorContext(this.repo.path);
    if (candidate && !relativeInRepo(this.repo.path, candidate.path)) candidate = undefined;
    const key = candidate ? this.autoKey(candidate) : undefined;
    if (key !== this.suppressedAuto) this.suppressedAuto = undefined;
    for (const [id, chip] of this.chips) if (chip.auto) this.chips.delete(id);
    if (candidate && key !== this.suppressedAuto) this.chips.set('auto', { ...candidate, id: 'auto', auto: true });
    this.emitState();
  }

  private async searchFiles(requestId: number, query: string): Promise<void> {
    if (!this.repo) return this.post?.({ type: 'fileResults', requestId, files: [] });
    const now = Date.now();
    if (!this.fileCache || this.fileCache.root !== this.repo.path || now - this.fileCache.at > 10_000) {
      this.fileCache = { at: now, root: this.repo.path, files: await this.env.listFiles(this.repo.path) };
    }
    this.post?.({ type: 'fileResults', requestId, files: rankFiles(this.fileCache.files, query, 30) });
  }

  private async openFile(p: string): Promise<void> {
    if (!this.repo) return;
    const rel = relativeInRepo(this.repo.path, p);
    if (!rel) {
      this.env.log('Refused to open a path outside the bound repository.');
      return;
    }
    await this.env.openChangedFile(this.repo.path, rel);
  }

  // ---------------------------------------------------------------- view state

  private fail(err: unknown): void {
    if (err instanceof ApiError && err.isUnauthorized) return this.markUnauthorized();
    this.error = err instanceof ApiError && err.hint ? `${err.message} ${err.hint}` : err instanceof Error ? err.message : String(err);
    this.emitState();
  }

  private setPhase(phase: Phase): void {
    this.phase = phase;
    this.reportActivity();
    this.emitState();
  }

  private reportActivity(): void {
    if (this.phase.kind !== 'ready' || this.unauthorized || this.connection === 'offline') return this.env.report('offline');
    if (!this.chat) return this.env.report('connected');
    if (this.chat.status === 'queued') return this.env.report('waiting');
    if (this.chat.status === 'running' || this.chat.status === 'stopping') return this.env.report('working');
    this.env.report('connected');
  }

  private draftKey(): string {
    return `draft:${this.repo?.path ?? ''}:${this.chat ? String(this.chat.id) : 'new'}`;
  }

  private lastChatKey(): string {
    return `lastChat:${this.repo?.path ?? ''}`;
  }

  private chatView(): ChatView | null {
    const c = this.chat;
    if (!c) return null;
    return {
      id: String(c.id),
      title: c.title || 'New chat',
      status: c.status,
      waitingReason: c.waiting_reason ?? null,
      vendor: c.vendor ?? null,
      model: c.model ?? null,
      billing: c.billing ?? null,
      profileId: c.profile_id === null || c.profile_id === undefined ? null : String(c.profile_id),
    };
  }

  uiState(): UiState {
    const chips: Chip[] = [];
    for (const c of this.chips.values()) {
      const lines = c.kind === 'selection' && c.startLine ? `:${c.startLine}${c.endLine && c.endLine !== c.startLine ? `-${c.endLine}` : ''}` : '';
      const base = c.path.slice(c.path.lastIndexOf('/') + 1);
      chips.push({ id: c.id, kind: c.kind, label: `${base}${lines}`, title: `${c.path}${lines}`, auto: c.auto });
    }
    for (const i of this.images.values()) chips.push({ id: i.id, kind: 'image', label: i.name, title: `${i.name} (${Math.ceil(i.bytes.length / 1024)} KB)`, auto: false });
    const features = this.status?.features ?? NO_FEATURES;
    const queued = this.chat?.status === 'queued';
    return {
      phase: this.phase,
      trusted: this.env.trusted(),
      repo: this.repo ? { name: this.repo.name, path: this.repo.path } : null,
      chat: this.chatView(),
      chats: this.chats.map((c) => ({ id: String(c.id), title: c.title || 'New chat', status: c.status, updatedAt: c.updated_at })),
      connection: this.connection,
      unauthorized: this.unauthorized,
      edition: this.status?.edition ?? null,
      features: { ...features },
      upgradeUrl: this.status?.upgrade_url ?? null,
      freeLimitWait: queued && (this.chatLimitHit || !features.parallel_chats),
      options: buildPickerOptions(this.options, this.status),
      selectedKey: this.selected,
      chips,
      pending: this.pending.map(({ localId, text, state, error }) => ({ localId, text, state, ...(error ? { error } : {}) })),
      error: this.error,
      notice: this.notice,
      sendWithModifierEnter: this.env.settings().sendWithModifierEnter,
      isTab: this.isTab,
    };
  }

  emitState(): void {
    this.post?.({ type: 'state', state: this.uiState() });
  }

  private emitTranscript(): void {
    this.post?.({ type: 'transcriptReset', items: this.transcript.list() });
    for (const l of this.transcript.liveEntries()) this.post?.({ type: 'delta', itemId: l.itemId, field: l.field, text: l.text });
  }

  private emitAll(): void {
    this.emitState();
    this.emitTranscript();
    this.post?.({ type: 'draft', text: this.env.storageGet<string>(this.draftKey()) ?? '' });
  }
}
