/**
 * Messages between the extension host and the chat panel. The panel is
 * untrusted: every message it sends is checked by `parseWebviewMessage`.
 * Nothing here ever carries the editor token.
 */

export type ConnectionState = 'connecting' | 'open' | 'reconnecting' | 'offline' | 'closed';

export type Phase =
  | { kind: 'loading'; message: string }
  | { kind: 'unsupported'; message: string }
  | { kind: 'not_installed' }
  | { kind: 'starting'; message: string }
  | { kind: 'start_failed'; reason: string }
  | { kind: 'offline'; message: string }
  | { kind: 'update_extension'; message: string }
  | { kind: 'update_server'; message: string }
  | { kind: 'connect'; reconnect: boolean }
  | { kind: 'pairing'; code: string; approveUrl: string }
  | { kind: 'pair_failed'; reason: string }
  | { kind: 'no_folder' }
  | { kind: 'pick_folder'; folders: { name: string; path: string }[] }
  | { kind: 'not_git'; path: string }
  | { kind: 'unknown_repo'; path: string; hostedName: string | null }
  | { kind: 'ready' };

export type ProFeature = 'subscription_billing' | 'parallel_chats' | 'live_steering' | 'named_profiles';

export interface ViewItem {
  id: string;
  type: string;
  status: string;
  data: Record<string, unknown>;
}

export interface ChatView {
  id: string;
  title: string;
  status: string;
  waitingReason: string | null;
  vendor: string | null;
  model: string | null;
  billing: string | null;
  profileId: string | null;
}

export interface ChatSummary {
  id: string;
  title: string;
  status: string;
  updatedAt: string;
}

export type ModelSelection =
  | { type: 'profile'; id: string }
  | { type: 'model'; vendor: string; model: string; billing: string };

export interface PickerOption {
  key: string;
  label: string;
  group: 'profile' | 'model';
  selection: ModelSelection;
  disabled: boolean;
  reason?: string;
  locked?: ProFeature;
}

export interface Chip {
  id: string;
  kind: 'file' | 'selection' | 'image';
  label: string;
  title: string;
  auto: boolean;
}

export interface PendingMessage {
  localId: string;
  text: string;
  state: 'sending' | 'started' | 'queued' | 'live' | 'failed';
  error?: string;
}

export interface UiState {
  phase: Phase;
  trusted: boolean;
  repo: { name: string; path: string } | null;
  chat: ChatView | null;
  chats: ChatSummary[];
  connection: ConnectionState;
  unauthorized: boolean;
  edition: string | null;
  features: Record<ProFeature, boolean>;
  upgradeUrl: string | null;
  freeLimitWait: boolean;
  options: PickerOption[];
  selectedKey: string | null;
  chips: Chip[];
  pending: PendingMessage[];
  error: string | null;
  notice: string | null;
  sendWithModifierEnter: boolean;
  isTab: boolean;
}

export type HostToWebview =
  | { type: 'state'; state: UiState }
  | { type: 'draft'; text: string }
  | { type: 'transcriptReset'; items: ViewItem[] }
  | { type: 'items'; items: ViewItem[] }
  | { type: 'delta'; itemId: string; field: string; text: string }
  | { type: 'liveReset' }
  | { type: 'fileResults'; requestId: number; files: string[] }
  | { type: 'sendResult'; requestId: number; ok: boolean; error?: string }
  | { type: 'focusInput' };

export type WebviewToHost =
  | { type: 'ready' }
  | { type: 'send'; requestId: number; text: string }
  | { type: 'stop' }
  | { type: 'draft'; text: string }
  | { type: 'newChat' }
  | { type: 'openChat'; chatId: string }
  | { type: 'renameChat'; chatId: string; title: string }
  | { type: 'openInDashboard'; chatId: string }
  | { type: 'openInTab' }
  | { type: 'selectModel'; key: string }
  | { type: 'removeChip'; id: string }
  | { type: 'searchFiles'; requestId: number; query: string }
  | { type: 'addFile'; path: string }
  | { type: 'addImage'; name: string; mime: string; dataBase64: string }
  | { type: 'openFile'; path: string }
  | { type: 'openLink'; url: string }
  | { type: 'copy'; text: string }
  | { type: 'proInfo'; feature: ProFeature }
  | {
      type: 'action';
      action:
        | 'connect'
        | 'reconnect'
        | 'cancelPairing'
        | 'retryStart'
        | 'showLogs'
        | 'install'
        | 'addFolder'
        | 'initRepo'
        | 'refresh'
        | 'upgrade'
        | 'openApprove'
        | 'updateExtension'
        | 'updateServer';
    }
  | { type: 'pickFolder'; path: string };

export const MAX_TEXT = 200_000;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

const ACTIONS = new Set([
  'connect',
  'reconnect',
  'cancelPairing',
  'retryStart',
  'showLogs',
  'install',
  'addFolder',
  'initRepo',
  'refresh',
  'upgrade',
  'openApprove',
  'updateExtension',
  'updateServer',
]);
const FEATURES = new Set<ProFeature>(['subscription_billing', 'parallel_chats', 'live_steering', 'named_profiles']);

function str(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max;
}
function int(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}
function id(v: unknown): v is string {
  return str(v, 128) && /^[\w.:-]+$/.test(v);
}

/** Returns a well-formed message or `null`. Unknown fields are dropped. */
export function parseWebviewMessage(raw: unknown): WebviewToHost | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  switch (m.type) {
    case 'ready':
    case 'stop':
    case 'newChat':
    case 'openInTab':
      return { type: m.type };
    case 'send':
      return int(m.requestId) && str(m.text, MAX_TEXT) ? { type: 'send', requestId: m.requestId, text: m.text } : null;
    case 'draft':
      return str(m.text, MAX_TEXT) ? { type: 'draft', text: m.text } : null;
    case 'openChat':
    case 'openInDashboard':
      return id(m.chatId) ? { type: m.type, chatId: m.chatId } : null;
    case 'renameChat':
      return id(m.chatId) && str(m.title, 200) && m.title.trim() ? { type: 'renameChat', chatId: m.chatId, title: m.title.trim() } : null;
    case 'selectModel':
      return str(m.key, 300) ? { type: 'selectModel', key: m.key } : null;
    case 'removeChip':
      return id(m.id) ? { type: 'removeChip', id: m.id } : null;
    case 'searchFiles':
      return int(m.requestId) && str(m.query, 300) ? { type: 'searchFiles', requestId: m.requestId, query: m.query } : null;
    case 'addFile':
    case 'openFile':
      return str(m.path, 4096) && m.path.length > 0 && !m.path.includes('\0') ? { type: m.type, path: m.path } : null;
    case 'addImage': {
      if (!str(m.name, 255) || !str(m.mime, 50) || typeof m.dataBase64 !== 'string') return null;
      if (!(IMAGE_MIMES as readonly string[]).includes(m.mime)) return null;
      // base64 is 4/3 of the bytes
      if (m.dataBase64.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4) return null;
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(m.dataBase64)) return null;
      return { type: 'addImage', name: m.name, mime: m.mime, dataBase64: m.dataBase64 };
    }
    case 'openLink':
      return str(m.url, 4096) ? { type: 'openLink', url: m.url } : null;
    case 'copy':
      return str(m.text, MAX_TEXT * 5) ? { type: 'copy', text: m.text } : null;
    case 'proInfo':
      return typeof m.feature === 'string' && FEATURES.has(m.feature as ProFeature) ? { type: 'proInfo', feature: m.feature as ProFeature } : null;
    case 'action':
      return typeof m.action === 'string' && ACTIONS.has(m.action)
        ? ({ type: 'action', action: m.action } as WebviewToHost)
        : null;
    case 'pickFolder':
      return str(m.path, 4096) ? { type: 'pickFolder', path: m.path } : null;
    default:
      return null;
  }
}

export const PRO_INFO: Record<ProFeature, string> = {
  subscription_billing: 'Use the subscription you already pay a vendor for, instead of API keys billed per token.',
  parallel_chats: 'Run several chats at the same time. On Free, a second chat waits until the first one finishes its turn.',
  live_steering: 'Messages you send while the agent works reach it right away, so you can steer the running turn.',
  named_profiles: 'Pick a named rotation profile that chains several models and moves on when one is busy or fails.',
};

/** Item statuses that mean the item is still being written. Shared by the host and the webview. */
export const UNFINISHED_STATUSES: ReadonlySet<string> = new Set(['in_progress', 'running', 'pending', 'streaming', 'started']);

export function isUnfinished(item: { status: string }): boolean {
  return UNFINISHED_STATUSES.has(item.status);
}
