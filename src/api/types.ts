/** Editor API contract, version 1. Only the shapes the extension reads. */

export const SUPPORTED_API_VERSION = 1;

export type ErrorCode =
  | 'unauthorized'
  | 'not_found'
  | 'invalid'
  | 'not_git'
  | 'forbidden_path'
  | 'pro_required'
  | 'chat_limit'
  | 'rate_limited'
  | 'worker_unavailable';

export interface ApiErrorBody {
  error: string;
  code: ErrorCode | string;
  hint?: string;
}

export interface PairStartResponse {
  pair_id: string;
  code: string;
  approve_url: string;
  expires_at: string;
}

export interface ClientStatus {
  api_version: number;
  /** The oldest editor API the server still serves; absent on older servers. */
  min_api_version?: number;
  /** The oldest extension the server works with; absent on older servers. */
  min_extension_version?: string;
  version: string;
  edition: string;
  worker_ok: boolean;
  limits: { parallel_chats: number };
  features: {
    live_steering: boolean;
    subscription_billing: boolean;
    parallel_chats: boolean;
    named_profiles: boolean;
  };
  upgrade_url: string;
}

export interface Profile {
  id: string | number;
  name: string;
  is_default: boolean;
  steps: unknown;
}

export interface ModelOption {
  vendor: string;
  model: string;
  label: string;
  billing: string;
  available: boolean;
  reason?: string;
}

export interface ClientOptions {
  profiles: Profile[];
  models: ModelOption[];
}

export interface Repo {
  id: string | number;
  name: string;
  path: string;
}

export interface RepoMatch {
  repo: Repo | null;
  hosted_match: { id: string | number; name: string } | null;
  git_root: string | null;
}

export type ChatStatus = 'idle' | 'queued' | 'running' | 'stopping';

export interface Chat {
  id: string | number;
  task_key: string;
  title: string;
  repo_id: string | number;
  status: ChatStatus;
  waiting_reason: string | null;
  vendor: string | null;
  model: string | null;
  billing: string | null;
  profile_id: string | number | null;
  created_at: string;
  updated_at: string;
  dashboard_url: string;
}

export interface ChatSettings {
  profile_id?: string | number | null;
  vendor?: string | null;
  model?: string | null;
  billing?: string | null;
}

export interface ContextEntry {
  kind: 'file' | 'selection';
  path: string;
  start_line?: number;
  end_line?: number;
  text?: string;
}

export interface SendMessageBody {
  client_message_id: string;
  text: string;
  context?: ContextEntry[];
  attachment_ids?: string[];
}

export type Delivery = 'started' | 'queued' | 'live';

export interface SendMessageResponse {
  item_id: string;
  delivery: Delivery;
}

export interface TranscriptItem {
  seq: number;
  id: string;
  type: string;
  status: string;
  data: Record<string, unknown>;
}

export interface DeltaEvent {
  item_id: string;
  field: string;
  text: string;
}

export type StreamEvent =
  | { kind: 'item'; item: TranscriptItem }
  | { kind: 'delta'; delta: DeltaEvent }
  | { kind: 'state'; chat: Chat };
