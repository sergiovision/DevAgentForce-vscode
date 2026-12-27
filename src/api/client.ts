import { ApiError, OfflineError, RoutesMissingError } from './errors';
import { loopbackOrigin } from './loopback';
import type {
  Chat,
  ChatSettings,
  ClientOptions,
  ClientStatus,
  PairStartResponse,
  Repo,
  RepoMatch,
  SendMessageBody,
  SendMessageResponse,
} from './types';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type TokenSource = () => Promise<string | undefined>;

export interface ClientOptionsInit {
  baseUrl: string;
  token?: TokenSource;
  fetch?: FetchLike;
  timeoutMs?: number;
}

export type ClaimResult =
  | { status: 'pending' }
  | { status: 'approved'; token: string }
  | { status: 'denied' }
  | { status: 'expired' };

const enc = encodeURIComponent;

/**
 * Database ids travel as JSON numbers: DevAgentForce rejects `"7"` where it
 * expects `7`. The extension keeps ids as strings internally, so digit-only
 * strings are turned back into numbers on the way out.
 */
export function wireId<T extends string | number | null | undefined>(id: T): T | number {
  return typeof id === 'string' && /^[1-9]\d{0,15}$/.test(id) ? Number(id) : id;
}

function wireSettings<T extends ChatSettings>(s: T): T {
  return 'profile_id' in s ? { ...s, profile_id: wireId(s.profile_id) } : s;
}

/** Thin typed client for the Editor API. Lives in the extension host only. */
export class ApiClient {
  readonly origin: string;
  private readonly token: TokenSource;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(init: ClientOptionsInit) {
    const origin = loopbackOrigin(init.baseUrl);
    if (!origin) throw new Error('DevAgentForce must be on this machine (a loopback address).');
    this.origin = origin;
    this.token = init.token ?? (async () => undefined);
    this.fetchImpl = init.fetch ?? ((i, r) => fetch(i, r));
    this.timeoutMs = init.timeoutMs ?? 15_000;
  }

  /**
   * `GET /api/version`, no token. Resolves true when DevAgentForce answers,
   * and not when another program happens to listen on the port. The web tier
   * itself waits up to 5 s for a busy worker before it answers.
   */
  async ping(timeoutMs = 6_000): Promise<boolean> {
    try {
      const res = await this.fetchImpl(`${this.origin}/api/version`, {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
      if (!res.ok) return false;
      const body = (await res.json()) as { web?: unknown } | null;
      return typeof body?.web === 'object' && body.web !== null;
    } catch {
      return false;
    }
  }

  // ---- pairing (no token) ----
  startPairing(clientName: string, challenge: string): Promise<PairStartResponse> {
    return this.json('POST', '/api/client/pair', { client_name: clientName, challenge }, false);
  }

  async claimPairing(pairId: string, verifier: string): Promise<ClaimResult> {
    const res = await this.raw('POST', `/api/client/pair/${enc(pairId)}/claim`, { verifier }, false);
    if (res.status === 202) return { status: 'pending' };
    if (res.status === 403) return { status: 'denied' };
    if (res.status === 410) return { status: 'expired' };
    if (res.ok) {
      const body = await readJson<{ token?: unknown }>(res);
      if (typeof body.token === 'string' && body.token) return { status: 'approved', token: body.token };
      throw new ApiError(res.status, 'invalid', 'The pairing answer had no token.');
    }
    throw await toError(res);
  }

  // ---- authenticated routes ----
  status(): Promise<ClientStatus> {
    return this.json('GET', '/api/client/status');
  }
  options(): Promise<ClientOptions> {
    return this.json('GET', '/api/client/options');
  }
  matchRepo(path: string, remote?: string): Promise<RepoMatch> {
    return this.json('POST', '/api/client/repos/match', remote ? { path, remote } : { path });
  }
  async addRepo(path: string): Promise<Repo> {
    return (await this.json<{ repo: Repo }>('POST', '/api/client/repos', { path })).repo;
  }
  async listChats(repoId: string | number): Promise<Chat[]> {
    return (await this.json<{ chats: Chat[] }>('GET', `/api/client/chats?repo_id=${enc(String(repoId))}`)).chats;
  }
  /** `titleHint` is the first message: DevAgentForce names the chat's task key after it. */
  async createChat(repoId: string | number, settings: ChatSettings = {}, titleHint = ''): Promise<Chat> {
    const hint = titleHint.trim().slice(0, 200);
    const body = { repo_id: wireId(repoId), ...wireSettings(settings), ...(hint ? { title_hint: hint } : {}) };
    return (await this.json<{ chat: Chat }>('POST', '/api/client/chats', body)).chat;
  }
  async getChat(id: string | number): Promise<Chat> {
    return (await this.json<{ chat: Chat }>('GET', `/api/client/chats/${enc(String(id))}`)).chat;
  }
  async updateChat(id: string | number, patch: ChatSettings & { title?: string }): Promise<Chat> {
    return (await this.json<{ chat: Chat }>('PATCH', `/api/client/chats/${enc(String(id))}`, wireSettings(patch))).chat;
  }
  async uploadAttachment(id: string | number, name: string, mime: string, bytes: Uint8Array): Promise<{ attachment_id: string; name: string }> {
    const form = new FormData();
    form.append('file', new Blob([bytes as BlobPart], { type: mime }), name);
    const res = await this.send('POST', `/api/client/chats/${enc(String(id))}/attachments`, form, true, 60_000);
    if (!res.ok) throw await toError(res);
    return readJson<{ attachment_id: string; name: string }>(res);
  }
  sendMessage(id: string | number, body: SendMessageBody): Promise<SendMessageResponse> {
    return this.json('POST', `/api/client/chats/${enc(String(id))}/messages`, body);
  }
  async stop(id: string | number): Promise<void> {
    await this.json('POST', `/api/client/chats/${enc(String(id))}/stop`, {});
  }

  /** Opens the event stream. The caller owns the abort signal. */
  async openStream(id: string | number, after: number, signal: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    if (after > 0) headers['Last-Event-ID'] = String(after);
    const token = await this.token();
    if (token) headers.Authorization = `Bearer ${token}`;
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.origin}/api/client/chats/${enc(String(id))}/stream?after=${after}`, {
        method: 'GET',
        headers,
        signal,
        redirect: 'error',
      });
    } catch (err) {
      if (signal.aborted) throw err;
      throw new OfflineError();
    }
    if (!res.ok) throw await toError(res);
    return res;
  }

  private async json<T>(method: string, path: string, body?: unknown, auth = true): Promise<T> {
    const res = await this.raw(method, path, body, auth);
    if (!res.ok) throw await toError(res);
    return readJson<T>(res);
  }

  private raw(method: string, path: string, body: unknown, auth: boolean): Promise<Response> {
    return this.send(method, path, body === undefined ? undefined : JSON.stringify(body), auth);
  }

  private async send(method: string, path: string, body: BodyInit | undefined, auth: boolean, timeoutMs = this.timeoutMs): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (typeof body === 'string') headers['Content-Type'] = 'application/json';
    if (auth) {
      const token = await this.token();
      if (!token) throw new ApiError(401, 'unauthorized', 'Not connected to DevAgentForce.');
      headers.Authorization = `Bearer ${token}`;
    }
    try {
      return await this.fetchImpl(`${this.origin}${path}`, {
        method,
        headers,
        body: body ?? null,
        signal: AbortSignal.timeout(timeoutMs),
        // Never follow a redirect: it could carry the token off this machine.
        redirect: 'error',
      });
    } catch {
      throw new OfflineError();
    }
  }
}

/** The body of a successful answer. A connection lost halfway counts as offline. */
async function readJson<T>(res: Response): Promise<T> {
  let text: string;
  try {
    text = await res.text();
  } catch {
    throw new OfflineError();
  }
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new ApiError(res.status, 'invalid', 'DevAgentForce sent an answer this extension cannot read.');
  }
}

export async function toError(res: Response): Promise<ApiError> {
  let parsed: { error?: unknown; code?: unknown; hint?: unknown } | undefined;
  try {
    const text = await res.text();
    parsed = text ? (JSON.parse(text) as typeof parsed) : undefined;
  } catch {
    parsed = undefined;
  }
  const code = typeof parsed?.code === 'string' ? parsed.code : undefined;
  if (!code && (res.status === 404 || res.status === 405)) return new RoutesMissingError();
  const message = typeof parsed?.error === 'string' ? parsed.error : `DevAgentForce answered ${res.status}.`;
  const hint = typeof parsed?.hint === 'string' ? parsed.hint : undefined;
  return new ApiError(res.status, code ?? (res.status === 401 ? 'unauthorized' : 'http_error'), message, hint, retryAfter(res));
}

function retryAfter(res: Response): number | undefined {
  const seconds = Number(res.headers.get('retry-after') ?? NaN);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1_000 : undefined;
}
