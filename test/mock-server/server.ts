/**
 * Mock DevAgentForce implementing Editor API contract v1: pairing, status,
 * options, repositories, chats, messages, stop and the SSE stream with
 * reconnects, plus Free and Pro answers. Test control routes live under
 * `/__mock/`. The simulated agent writes a file in the repository so the
 * change shows in Source Control.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';

export type Edition = 'free' | 'pro';

export interface MockOptions {
  port?: number;
  edition?: Edition;
  /** Approve pairings on the first claim. */
  autoApprove?: boolean;
  /** Milliseconds between simulated agent steps. */
  tickMs?: number;
  pingMs?: number;
  /** Write a file into the repository on each turn. */
  writeFiles?: boolean;
  apiVersion?: number;
  /** The oldest editor API served; omitted from the status when unset, as on older servers. */
  minApiVersion?: number | null;
  /** The oldest extension served; omitted from the status when unset. */
  minExtensionVersion?: string | null;
  /** The DevAgentForce version reported. */
  serverVersion?: string;
  /** Pretend to be an older DevAgentForce without editor routes. */
  noEditorRoutes?: boolean;
}

interface Item {
  seq: number;
  id: string;
  type: string;
  status: string;
  data: Record<string, unknown>;
}

interface ChatRec {
  id: string;
  task_key: string;
  title: string;
  repo_id: string;
  status: 'idle' | 'queued' | 'running' | 'stopping';
  waiting_reason: string | null;
  vendor: string | null;
  model: string | null;
  billing: string | null;
  profile_id: string | null;
  created_at: string;
  updated_at: string;
  dashboard_url: string;
  items: Item[];
  live: Map<string, Map<string, string>>;
  clientIds: Map<string, string>;
  queue: { text: string; itemId: string }[];
  abort?: AbortController | undefined;
}

interface Pairing {
  pair_id: string;
  code: string;
  challenge: string;
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'claimed';
  expires: number;
}

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export class MockDevAgentForce {
  readonly opts: Required<Omit<MockOptions, 'port'>>;
  server!: Server;
  url = '';
  tokens = new Set<string>();
  pairings = new Map<string, Pairing>();
  repos: { id: string; name: string; path: string; remote?: string; hosted?: boolean }[] = [];
  chats = new Map<string, ChatRec>();
  streams = new Map<string, Set<ServerResponse>>();
  workerOk = true;
  requests: { method: string; path: string; auth: string | undefined; body: unknown }[] = [];
  private faults: { match: string | RegExp; status: number; left: number; headers: Record<string, string> }[] = [];
  private nextId = 1;
  private seqs = new Map<string, number>();
  private pingTimer: ReturnType<typeof setInterval> | undefined;

  constructor(opts: MockOptions = {}) {
    this.opts = {
      edition: opts.edition ?? 'free',
      autoApprove: opts.autoApprove ?? false,
      tickMs: opts.tickMs ?? 40,
      pingMs: opts.pingMs ?? 15_000,
      writeFiles: opts.writeFiles ?? true,
      apiVersion: opts.apiVersion ?? 1,
      minApiVersion: opts.minApiVersion ?? null,
      minExtensionVersion: opts.minExtensionVersion ?? null,
      serverVersion: opts.serverVersion ?? '2.0.278-mock',
      noEditorRoutes: opts.noEditorRoutes ?? false,
    };
  }

  async start(port = 0): Promise<string> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server.listen(port, '127.0.0.1', resolve));
    const addr = this.server.address() as AddressInfo;
    this.url = `http://127.0.0.1:${addr.port}`;
    this.pingTimer = setInterval(() => {
      for (const set of this.streams.values()) for (const res of set) res.write(': ping\n\n');
    }, this.opts.pingMs);
    return this.url;
  }

  async close(): Promise<void> {
    if (this.pingTimer) clearInterval(this.pingTimer);
    for (const c of this.chats.values()) c.abort?.abort();
    this.dropStreams();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  // ---------------------------------------------------------------- control

  /** Issue a token directly (tests that skip pairing). */
  issueToken(): string {
    const t = `dfe_${b64url(randomBytes(24))}`;
    this.tokens.add(t);
    return t;
  }

  addRepo(p: string, name = path.basename(p), remote?: string, hosted = false): { id: string; name: string; path: string } {
    const r: { id: string; name: string; path: string; remote?: string; hosted?: boolean } = { id: String(this.nextId++), name, path: p, hosted };
    if (remote) r.remote = remote;
    this.repos.push(r);
    return { id: r.id, name: r.name, path: r.path };
  }

  approveAll(): void {
    for (const p of this.pairings.values()) if (p.status === 'pending') p.status = 'approved';
  }

  /** The next `times` requests to `match` answer `status` instead. */
  failNext(match: string | RegExp, status: number, times = 1, headers: Record<string, string> = {}): void {
    this.faults.push({ match, status, left: times, headers });
  }

  dropStreams(): void {
    for (const set of this.streams.values()) for (const res of set) res.destroy();
    this.streams.clear();
  }

  // ---------------------------------------------------------------- http

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const p = url.pathname;
    let body: unknown;
    try {
      body = await readBody(req);
    } catch {
      return this.err(res, 400, 'invalid', 'Bad body.');
    }
    const auth = req.headers.authorization;
    this.requests.push({ method: req.method ?? 'GET', path: p + url.search, auth, body: body instanceof Buffer ? '<binary>' : body });

    if (p === '/api/version' && req.method === 'GET') {
      return this.json(res, 200, { web: { semver: this.opts.serverVersion, edition: this.opts.edition } });
    }
    if (p.startsWith('/__mock/')) return this.control(p, body, res);
    const fault = this.faults.find((f) => f.left > 0 && (typeof f.match === 'string' ? f.match === p : f.match.test(p)));
    if (fault) {
      fault.left--;
      for (const [k, v] of Object.entries(fault.headers)) res.setHeader(k, v);
      return this.err(res, fault.status, fault.status === 429 ? 'rate_limited' : 'worker_unavailable', 'Injected fault.');
    }
    if (this.opts.noEditorRoutes && p.startsWith('/api/client/')) {
      res.writeHead(404, { 'content-type': 'text/html' });
      res.end('<!doctype html><title>404</title>');
      return;
    }
    if (req.headers.origin) return this.err(res, 403, 'forbidden', 'Origin not allowed.');

    // pairing (no token)
    if (p === '/api/client/pair' && req.method === 'POST') {
      const b = body as { client_name?: unknown; challenge?: unknown };
      if (typeof b?.client_name !== 'string' || typeof b?.challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(b.challenge)) {
        return this.err(res, 400, 'invalid', 'client_name and challenge are required.');
      }
      const pair: Pairing = {
        pair_id: randomUUID(),
        code: randomBytes(3).toString('hex').toUpperCase(),
        challenge: b.challenge,
        status: 'pending',
        expires: Date.now() + 5 * 60_000,
      };
      this.pairings.set(pair.pair_id, pair);
      return this.json(res, 200, {
        pair_id: pair.pair_id,
        code: pair.code,
        approve_url: `${this.url}/connect/editor?pair=${pair.pair_id}`,
        expires_at: new Date(pair.expires).toISOString(),
      });
    }
    let m = /^\/api\/client\/pair\/([^/]+)\/claim$/.exec(p);
    if (m && req.method === 'POST') {
      const pair = this.pairings.get(decodeURIComponent(m[1]!));
      if (!pair) return this.err(res, 404, 'not_found', 'No such pairing.');
      const verifier = (body as { verifier?: unknown })?.verifier;
      const ok = typeof verifier === 'string' && b64url(createHash('sha256').update(verifier).digest()) === pair.challenge;
      if (!ok) return this.err(res, 403, 'unauthorized', 'Verifier does not match.');
      if (Date.now() > pair.expires && pair.status === 'pending') pair.status = 'expired';
      if (this.opts.autoApprove && pair.status === 'pending') pair.status = 'approved';
      if (pair.status === 'pending') return this.json(res, 202, { status: 'pending' });
      if (pair.status === 'denied') return this.err(res, 403, 'unauthorized', 'Denied.');
      if (pair.status === 'expired' || pair.status === 'claimed') return this.err(res, 410, 'not_found', 'Expired.');
      pair.status = 'claimed';
      return this.json(res, 200, { token: this.issueToken() });
    }
    if (p === '/connect/editor') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><title>Approve</title><p>Mock approval page. Tests approve through /__mock/approve.</p>');
      return;
    }

    // everything else needs the editor token
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
    if (!token || !this.tokens.has(token)) return this.err(res, 401, 'unauthorized', 'Unknown or revoked editor token.');
    if (!p.startsWith('/api/client/')) return this.err(res, 404, 'not_found', 'No such route.');

    if (p === '/api/client/status' && req.method === 'GET') return this.json(res, 200, this.status());
    if (p === '/api/client/options' && req.method === 'GET') return this.json(res, 200, this.options());
    if (p === '/api/client/repos/match' && req.method === 'POST') {
      const b = body as { path?: unknown; remote?: unknown };
      if (typeof b?.path !== 'string') return this.err(res, 400, 'invalid', 'path is required.');
      const wanted = b.path;
      const gitRoot = findGitRootSync(wanted);
      const repo = this.repos.find((r) => !r.hosted && samePath(r.path, gitRoot ?? wanted));
      const hosted = !repo && typeof b.remote === 'string' ? this.repos.find((r) => r.hosted && r.remote === b.remote) : undefined;
      return this.json(res, 200, {
        repo: repo ? { id: repo.id, name: repo.name, path: repo.path } : null,
        hosted_match: hosted ? { id: hosted.id, name: hosted.name } : null,
        git_root: gitRoot,
      });
    }
    if (p === '/api/client/repos' && req.method === 'POST') {
      const b = body as { path?: unknown };
      if (typeof b?.path !== 'string') return this.err(res, 400, 'invalid', 'path is required.');
      const gitRoot = findGitRootSync(b.path);
      if (!gitRoot) return this.err(res, 400, 'not_git', 'Not a Git repository.', 'Initialize it first.');
      const existing = this.repos.find((r) => !r.hosted && samePath(r.path, gitRoot));
      return this.json(res, 201, { repo: existing ? { id: existing.id, name: existing.name, path: existing.path } : this.addRepo(gitRoot) });
    }
    if (p === '/api/client/chats' && req.method === 'GET') {
      const repoId = url.searchParams.get('repo_id');
      const list = [...this.chats.values()].filter((c) => c.repo_id === repoId).sort((a, b) => b.created_at.localeCompare(a.created_at));
      return this.json(res, 200, { chats: list.map(view) });
    }
    if (p === '/api/client/chats' && req.method === 'POST') {
      const b = (body ?? {}) as Record<string, unknown>;
      // Like DevAgentForce: ids are JSON numbers, not strings.
      if (typeof b.repo_id !== 'number' || !Number.isInteger(b.repo_id) || b.repo_id < 1) return this.err(res, 400, 'invalid', 'repo_id must be a positive integer');
      const repo = this.repos.find((r) => r.id === String(b.repo_id));
      if (!repo) return this.err(res, 404, 'not_found', 'No such repository.');
      if (b.billing === 'subscription' && this.opts.edition === 'free') return this.err(res, 402, 'pro_required', 'Subscription billing is a Pro feature.');
      const id = String(this.nextId++);
      const now = new Date(Date.now() + this.nextId).toISOString();
      const chat: ChatRec = {
        id,
        task_key: `EDITOR-${id}`,
        title: 'New chat',
        repo_id: repo.id,
        status: 'idle',
        waiting_reason: null,
        vendor: typeof b.vendor === 'string' ? b.vendor : null,
        model: typeof b.model === 'string' ? b.model : null,
        billing: typeof b.billing === 'string' ? b.billing : null,
        profile_id: b.profile_id !== undefined && b.profile_id !== null ? String(b.profile_id) : null,
        created_at: now,
        updated_at: now,
        dashboard_url: `${this.url}/tasks/EDITOR-${id}`,
        items: [],
        live: new Map(),
        clientIds: new Map(),
        queue: [],
      };
      this.chats.set(id, chat);
      return this.json(res, 201, { chat: view(chat) });
    }
    m = /^\/api\/client\/chats\/([^/]+)(\/[a-z]+)?$/.exec(p);
    if (m) {
      const chat = this.chats.get(decodeURIComponent(m[1]!));
      if (!chat) return this.err(res, 404, 'not_found', 'No such chat.');
      const sub = m[2] ?? '';
      if (sub === '' && req.method === 'GET') return this.json(res, 200, { chat: view(chat) });
      if (sub === '' && req.method === 'PATCH') {
        const b = (body ?? {}) as Record<string, unknown>;
        if (typeof b.title === 'string') chat.title = b.title.slice(0, 200);
        if (b.billing === 'subscription' && this.opts.edition === 'free') return this.err(res, 402, 'pro_required', 'Subscription billing is a Pro feature.');
        for (const k of ['vendor', 'model', 'billing'] as const) if (k in b) chat[k] = typeof b[k] === 'string' ? (b[k] as string) : null;
        if ('profile_id' in b) chat.profile_id = b.profile_id === null ? null : String(b.profile_id);
        chat.updated_at = new Date().toISOString();
        this.broadcastState(chat);
        return this.json(res, 200, { chat: view(chat) });
      }
      if (sub === '/attachments' && req.method === 'POST') {
        const size = body instanceof Buffer ? body.length : 0;
        if (size > 10 * 1024 * 1024 + 4096) return this.err(res, 413, 'invalid', 'Attachments can be up to 10 MB.');
        return this.json(res, 201, { attachment_id: `att_${this.nextId++}`, name: 'image.png' });
      }
      if (sub === '/messages' && req.method === 'POST') return this.message(chat, body, res);
      if (sub === '/stop' && req.method === 'POST') {
        if (chat.status === 'running') {
          chat.status = 'stopping';
          this.broadcastState(chat);
          chat.abort?.abort();
        } else if (chat.status === 'queued') {
          chat.queue = [];
          chat.status = 'idle';
          chat.waiting_reason = null;
          this.broadcastState(chat);
        }
        return this.json(res, 200, { ok: true });
      }
      if (sub === '/stream' && req.method === 'GET') {
        const after = Number(url.searchParams.get('after') ?? req.headers['last-event-id'] ?? 0) || 0;
        return this.stream(chat, after, res);
      }
    }
    return this.err(res, 404, 'not_found', 'No such route.');
  }

  private control(p: string, body: unknown, res: ServerResponse): void {
    const b = (body ?? {}) as Record<string, unknown>;
    switch (p) {
      case '/__mock/approve':
        this.approveAll();
        break;
      case '/__mock/deny':
        for (const x of this.pairings.values()) if (x.status === 'pending') x.status = 'denied';
        break;
      case '/__mock/edition':
        this.opts.edition = b.edition === 'pro' ? 'pro' : 'free';
        break;
      case '/__mock/drop':
        this.dropStreams();
        break;
      case '/__mock/revoke':
        this.tokens.clear();
        break;
      case '/__mock/repo':
        if (typeof b.path === 'string') return this.json(res, 200, { repo: this.addRepo(b.path, typeof b.name === 'string' ? b.name : undefined, typeof b.remote === 'string' ? b.remote : undefined, b.hosted === true) });
        break;
      case '/__mock/token':
        return this.json(res, 200, { token: this.issueToken() });
      case '/__mock/state':
        return this.json(res, 200, { chats: [...this.chats.values()].map((c) => ({ ...view(c), items: c.items })), repos: this.repos, requests: this.requests.length });
      default:
        return this.err(res, 404, 'not_found', 'No such control route.');
    }
    this.json(res, 200, { ok: true });
  }

  private status() {
    const pro = this.opts.edition === 'pro';
    return {
      api_version: this.opts.apiVersion,
      ...(this.opts.minApiVersion !== null ? { min_api_version: this.opts.minApiVersion } : {}),
      ...(this.opts.minExtensionVersion !== null ? { min_extension_version: this.opts.minExtensionVersion } : {}),
      version: this.opts.serverVersion,
      edition: this.opts.edition,
      worker_ok: this.workerOk,
      limits: { parallel_chats: pro ? 4 : 1 },
      features: { live_steering: pro, subscription_billing: pro, parallel_chats: pro, named_profiles: pro },
      upgrade_url: 'https://capitaltools.app/devagentforce/pro',
    };
  }

  private options() {
    return {
      profiles: [
        { id: 1, name: 'Default rotation', is_default: true, steps: [] },
        { id: 2, name: 'Fast and cheap', is_default: false, steps: [] },
      ],
      models: [
        { vendor: 'mockai', model: 'mock-large', label: 'Mock Large (API key)', billing: 'api', available: true },
        { vendor: 'mockai', model: 'mock-large', label: 'Mock Large (subscription)', billing: 'subscription', available: true },
        { vendor: 'otherai', model: 'other-1', label: 'Other 1', billing: 'api', available: false, reason: 'No API key configured' },
      ],
    };
  }

  // ---------------------------------------------------------------- messages and the simulated agent

  private message(chat: ChatRec, body: unknown, res: ServerResponse): void {
    const b = (body ?? {}) as Record<string, unknown>;
    if (typeof b.client_message_id !== 'string' || typeof b.text !== 'string') return this.err(res, 400, 'invalid', 'client_message_id and text are required.');
    if (!this.workerOk) return this.err(res, 503, 'worker_unavailable', 'The worker is not running.', 'Start DevAgentForce.');
    const existing = chat.clientIds.get(b.client_message_id);
    if (existing) {
      const it = chat.items.find((i) => i.id === existing);
      return this.json(res, 202, { item_id: existing, delivery: (it?.data.delivery as string) ?? 'started' });
    }
    if (Array.isArray(b.context)) {
      for (const c of b.context as { path?: unknown }[]) {
        if (typeof c?.path !== 'string' || c.path.startsWith('/') || c.path.split('/').includes('..')) return this.err(res, 400, 'forbidden_path', 'Context paths must stay inside the repository.');
      }
    }
    const pro = this.opts.edition === 'pro';
    let delivery: 'started' | 'queued' | 'live';
    if (chat.status === 'running' || chat.status === 'stopping') delivery = pro ? 'live' : 'queued';
    else if (chat.status === 'queued') delivery = 'queued';
    else {
      const running = [...this.chats.values()].filter((c) => c !== chat && (c.status === 'running' || c.status === 'stopping')).length;
      delivery = running >= (pro ? 4 : 1) ? 'queued' : 'started';
    }
    const id = `it_${this.nextId++}`;
    chat.clientIds.set(b.client_message_id, id);
    this.pushItem(chat, {
      id,
      type: 'user_message',
      status: 'completed',
      data: { text: b.text, delivery, attachments: Array.isArray(b.attachment_ids) ? b.attachment_ids : [] },
    });
    if (chat.title === 'New chat') {
      chat.title = b.text.slice(0, 60) || 'New chat';
    }
    if (delivery === 'started') void this.runTurn(chat, b.text, b.context);
    else if (delivery === 'queued') {
      chat.queue.push({ text: b.text, itemId: id });
      if (chat.status === 'idle') {
        chat.status = 'queued';
        chat.waiting_reason = pro ? 'Waiting for a free agent slot.' : 'Another chat is running. Free runs one chat at a time.';
      }
      this.broadcastState(chat);
    }
    this.json(res, 202, { item_id: id, delivery });
  }

  private async runTurn(chat: ChatRec, text: string, context: unknown): Promise<void> {
    const ctrl = new AbortController();
    chat.abort = ctrl;
    chat.status = 'running';
    chat.waiting_reason = null;
    this.broadcastState(chat);
    const started = Date.now();
    const tick = () => new Promise<void>((r) => setTimeout(r, this.opts.tickMs));
    let result: 'completed' | 'stopped' | 'failed' = 'completed';
    try {
      const reasoning = this.pushItem(chat, { id: `it_${this.nextId++}`, type: 'reasoning', status: 'in_progress', data: { text: '' } });
      await this.stream_text(chat, reasoning, 'text', 'Reading the request and the attached context.', tick, ctrl.signal);
      this.finish(chat, reasoning, 'text');

      if (/fail please/i.test(text)) {
        this.pushItem(chat, { id: `it_${this.nextId++}`, type: 'error', status: 'completed', data: { code: 'vendor_error', text: 'The model refused the request.' } });
        result = 'failed';
      } else {
        const cmd = this.pushItem(chat, { id: `it_${this.nextId++}`, type: 'command', status: 'in_progress', data: { command: 'git status --short', output: '', exit_code: null } });
        await this.stream_text(chat, cmd, 'output', ' M README.md\n', tick, ctrl.signal);
        cmd.data.exit_code = 0;
        this.finish(chat, cmd, 'output');
        this.pushItem(chat, { id: `it_${this.nextId++}`, type: 'tool_call', status: 'completed', data: { server: 'mock-mcp', name: 'search_docs', summary: 'Searched the docs for "editor".' } });
        this.pushItem(chat, { id: `it_${this.nextId++}`, type: 'mystery_type', status: 'completed', data: { text: 'An item type this client does not know.' } });

        const repo = this.repos.find((r) => r.id === chat.repo_id);
        if (repo && this.opts.writeFiles && existsSync(repo.path)) {
          const rel = 'AGENT_NOTES.md';
          appendFileSync(path.join(repo.path, rel), `- ${new Date().toISOString()} ${text.slice(0, 80).replace(/\n/g, ' ')}\n`);
          this.pushItem(chat, { id: `it_${this.nextId++}`, type: 'file_change', status: 'completed', data: { path: rel, change: 'modified' } });
        }
        const answer = this.pushItem(chat, { id: `it_${this.nextId++}`, type: 'assistant_message', status: 'in_progress', data: { text: '' } });
        await this.stream_text(chat, answer, 'text', replyFor(text, context), tick, ctrl.signal);
        this.finish(chat, answer, 'text');
      }
    } catch {
      result = 'stopped';
      for (const it of chat.items) {
        if (it.status === 'in_progress') {
          const fields = chat.live.get(it.id);
          if (fields) for (const [k, v] of fields) it.data[k] = v;
          chat.live.delete(it.id);
          this.pushItem(chat, { ...it, status: 'completed' });
        }
      }
    }
    this.pushItem(chat, {
      id: `it_${this.nextId++}`,
      type: 'turn_end',
      status: 'completed',
      data: { result, vendor: chat.vendor ?? 'mockai', model: chat.model ?? 'mock-large', duration_ms: Date.now() - started, tokens: { input: 1200, output: 340 }, cost_usd: 0.0123 },
    });
    chat.abort = undefined;
    chat.status = 'idle';
    chat.updated_at = new Date().toISOString();
    this.broadcastState(chat);
    // Next queued message in this chat, then chats waiting for a slot.
    const next = chat.queue.shift();
    if (next) {
      void this.runTurn(chat, next.text, undefined);
      return;
    }
    for (const other of this.chats.values()) {
      if (other.status === 'queued' && other.queue.length) {
        const n = other.queue.shift()!;
        void this.runTurn(other, n.text, undefined);
        break;
      }
    }
  }

  private async stream_text(chat: ChatRec, item: Item, field: string, text: string, tick: () => Promise<void>, signal: AbortSignal): Promise<void> {
    const parts = text.match(/\S+\s*|\s+/g) ?? [text];
    let fields = chat.live.get(item.id);
    if (!fields) {
      fields = new Map();
      chat.live.set(item.id, fields);
    }
    for (const part of parts) {
      if (signal.aborted) throw new Error('stopped');
      await tick();
      if (signal.aborted) throw new Error('stopped');
      fields.set(field, (fields.get(field) ?? '') + part);
      this.broadcast(chat, 'delta', { item_id: item.id, field, text: part });
    }
  }

  private finish(chat: ChatRec, item: Item, field: string): void {
    item.data[field] = chat.live.get(item.id)?.get(field) ?? item.data[field];
    chat.live.delete(item.id);
    this.pushItem(chat, { ...item, status: 'completed' });
  }

  private pushItem(chat: ChatRec, it: Omit<Item, 'seq'>): Item {
    const seq = (this.seqs.get(chat.id) ?? 0) + 1;
    this.seqs.set(chat.id, seq);
    const item: Item = { ...it, seq, data: { ...it.data } };
    const i = chat.items.findIndex((x) => x.id === it.id);
    if (i >= 0) chat.items.splice(i, 1);
    chat.items.push(item);
    this.broadcast(chat, 'item', item, seq);
    return item;
  }

  // ---------------------------------------------------------------- SSE

  private stream(chat: ChatRec, after: number, res: ServerResponse): void {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    let set = this.streams.get(chat.id);
    if (!set) {
      set = new Set();
      this.streams.set(chat.id, set);
    }
    set.add(res);
    res.on('close', () => set!.delete(res));
    write(res, 'state', { chat: view(chat) });
    for (const it of [...chat.items].sort((a, b) => a.seq - b.seq)) if (it.seq > after) write(res, 'item', it, it.seq);
    for (const [itemId, fields] of chat.live) for (const [field, text] of fields) write(res, 'delta', { item_id: itemId, field, text });
  }

  private broadcast(chat: ChatRec, event: string, data: unknown, id?: number): void {
    for (const res of this.streams.get(chat.id) ?? []) write(res, event, data, id);
  }

  private broadcastState(chat: ChatRec): void {
    chat.updated_at = new Date().toISOString();
    this.broadcast(chat, 'state', { chat: view(chat) });
  }

  private json(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  private err(res: ServerResponse, status: number, code: string, error: string, hint?: string): void {
    this.json(res, status, hint ? { error, code, hint } : { error, code });
  }
}

function write(res: ServerResponse, event: string, data: unknown, id?: number): void {
  res.write(`${id !== undefined ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function view(c: ChatRec) {
  return {
    id: c.id,
    task_key: c.task_key,
    title: c.title,
    repo_id: c.repo_id,
    status: c.status,
    waiting_reason: c.waiting_reason,
    vendor: c.vendor,
    model: c.model,
    billing: c.billing,
    profile_id: c.profile_id,
    created_at: c.created_at,
    updated_at: c.updated_at,
    dashboard_url: c.dashboard_url,
  };
}

function replyFor(text: string, context: unknown): string {
  if (/markdown-attack/i.test(text)) {
    return [
      'Here is some **hostile** output:',
      '<img src=x onerror="alert(1)"> <script>alert(2)</script>',
      '[click me](javascript:alert(3)) [cmd](command:workbench.action.terminal.new)',
      '![remote](https://example.invalid/track.png)',
      '```sh\nrm -rf / # never run this\n```',
    ].join('\n\n');
  }
  const files = Array.isArray(context) ? (context as { path?: string }[]).map((c) => c.path).filter(Boolean) : [];
  return [
    `Mock reply to: _${text.slice(0, 120).replace(/[_*`]/g, '')}_`,
    files.length ? `\nContext: ${files.map((f) => `\`${f}\``).join(', ')}` : '',
    '\n\nI added a line to `AGENT_NOTES.md`.\n\n```ts\nconsole.log("hello from the mock agent");\n```',
  ].join('');
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const buf = Buffer.concat(chunks);
      const type = req.headers['content-type'] ?? '';
      if (!buf.length) return resolve(undefined);
      if (type.includes('application/json')) {
        try {
          resolve(JSON.parse(buf.toString('utf8')));
        } catch (e) {
          reject(e);
        }
      } else resolve(buf);
    });
    req.on('error', reject);
  });
}

function findGitRootSync(p: string): string | null {
  let dir = path.resolve(p);
  for (;;) {
    try {
      statSync(path.join(dir, '.git'));
      return dir;
    } catch {
      /* walk up */
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function samePath(a: string, b: string): boolean {
  const n = (s: string) => path.resolve(s).replace(/[\\/]+$/, '').toLowerCase();
  return n(a) === n(b);
}

export async function startMockServer(opts: MockOptions = {}): Promise<MockDevAgentForce> {
  const m = new MockDevAgentForce(opts);
  await m.start(opts.port ?? 0);
  return m;
}
