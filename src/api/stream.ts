import type { ApiClient } from './client';
import { ApiError } from './errors';
import { SseParser, type SseEvent } from './sse';
import type { Chat, DeltaEvent, StreamEvent, TranscriptItem } from './types';

export type ConnectionState = 'connecting' | 'open' | 'reconnecting' | 'offline' | 'closed';

export interface StreamHandlers {
  onEvent(ev: StreamEvent): void;
  /** A new connection opened. Live text sent before it is stale and is resent by the server. */
  onConnected(): void;
  onConnection(state: ConnectionState): void;
  /** A failure that retrying cannot fix (401, chat gone, old server). The stream stops. */
  onFatal(err: ApiError): void;
}

export interface StreamOptions {
  after?: number;
  /** Delays between reconnect attempts, in ms. The last one repeats. */
  backoff?: number[];
  /** Reconnect when nothing (not even a ping) arrived for this long. */
  idleTimeoutMs?: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const DEFAULT_BACKOFF = [500, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

export function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done);
  });
}

/**
 * Keeps one chat's event stream open. Reconnects with backoff and the last
 * `seq`, drops items it has already seen, and reports the connection state.
 */
export class ChatStream {
  private seq: number;
  /** Items at or below this `seq` were loaded before the stream started. */
  private readonly floor: number;
  /** The newest `seq` seen for each item id, so a re-sent copy is dropped. */
  private readonly seen = new Map<string, number>();
  private readonly stopper = new AbortController();
  private current: AbortController | undefined;
  /** Ends the wait before the next attempt. */
  private wake: AbortController | undefined;
  private running = false;
  private readonly backoff: number[];
  private readonly idleTimeoutMs: number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;

  constructor(
    private readonly client: ApiClient,
    private readonly chatId: string | number,
    private readonly handlers: StreamHandlers,
    opts: StreamOptions = {},
  ) {
    this.seq = opts.after ?? 0;
    this.floor = this.seq;
    this.backoff = opts.backoff?.length ? opts.backoff : DEFAULT_BACKOFF;
    this.idleTimeoutMs = opts.idleTimeoutMs ?? 45_000;
    this.sleep = opts.sleep ?? defaultSleep;
  }

  get lastSeq(): number {
    return this.seq;
  }

  get disposed(): boolean {
    return this.stopper.signal.aborted;
  }

  /** False once the stream ended for good: disposed, or a failure that retrying cannot fix. */
  get active(): boolean {
    return this.running && !this.disposed;
  }

  start(): Promise<void> {
    if (this.running) return Promise.resolve();
    this.running = true;
    return this.loop();
  }

  /** Drop the current connection, or the wait for the next one, and reconnect now (for example after the window regains focus). */
  kick(): void {
    this.current?.abort();
    this.wake?.abort();
  }

  dispose(): void {
    this.stopper.abort();
    this.current?.abort();
    this.handlers.onConnection('closed');
  }

  private async loop(): Promise<void> {
    let failures = 0;
    while (!this.disposed) {
      this.handlers.onConnection(failures === 0 ? 'connecting' : failures < 3 ? 'reconnecting' : 'offline');
      let opened = false;
      try {
        opened = await this.connectOnce();
      } catch (err) {
        if (this.disposed) break;
        if (err instanceof ApiError && isFatal(err)) {
          this.running = false;
          this.handlers.onFatal(err);
          return;
        }
      }
      if (this.disposed) break;
      failures = opened ? 0 : failures + 1;
      const delay = this.backoff[Math.min(failures, this.backoff.length - 1)] ?? 1_000;
      if (failures >= 2) this.handlers.onConnection('offline');
      else if (!opened) this.handlers.onConnection('reconnecting');
      this.wake = new AbortController();
      await this.sleep(delay, AbortSignal.any([this.stopper.signal, this.wake.signal]));
      this.wake = undefined;
    }
    this.running = false;
  }

  /**
   * Returns true when the connection delivered at least one event (even if
   * it dropped later). A server that accepts and closes at once does not
   * count as healthy, so the backoff grows instead of retrying every 500 ms.
   */
  private async connectOnce(): Promise<boolean> {
    const ctrl = new AbortController();
    this.current = ctrl;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => ctrl.abort(), this.idleTimeoutMs);
    };
    // Armed before the request: a server that accepts it and never answers
    // would otherwise hold the stream in "connecting".
    arm();
    let res: Response;
    try {
      res = await this.client.openStream(this.chatId, this.seq, ctrl.signal);
      if (!res.body) throw new Error('empty stream');
    } catch (err) {
      clearTimeout(idle);
      throw err;
    }
    this.handlers.onConnected();
    this.handlers.onConnection('open');

    const parser = new SseParser();
    const decoder = new TextDecoder();
    const reader = res.body.getReader();
    arm();
    let healthy = false;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        arm();
        for (const ev of parser.feed(decoder.decode(value, { stream: true }))) {
          healthy = true;
          this.dispatch(ev);
        }
      }
    } catch {
      // dropped connection: reconnect
    } finally {
      if (idle) clearTimeout(idle);
      parser.end();
      try {
        await reader.cancel();
      } catch {
        /* already closed */
      }
    }
    return healthy;
  }

  private dispatch(ev: SseEvent): void {
    let payload: unknown;
    try {
      payload = JSON.parse(ev.data);
    } catch {
      return;
    }
    const parsed = parseStreamEvent(ev.event, payload);
    if (!parsed) return;
    if (parsed.kind === 'item') {
      // Dedupe per item, not by the highest seq: two writers can store items
      // in one order and publish them in the other. Dropping the late one
      // would hide a running message (and its live text) until it finished.
      const { id, seq } = parsed.item;
      if (seq <= this.floor || (this.seen.get(id) ?? 0) >= seq) return; // already seen: no repeats
      this.seen.set(id, seq);
      if (seq > this.seq) this.seq = seq;
    }
    this.handlers.onEvent(parsed);
  }
}

function isFatal(err: ApiError): boolean {
  return err.isUnauthorized || err.code === 'not_found' || err.code === 'routes_missing' || err.code === 'forbidden_path';
}

/** Validates the JSON of one stream event. Unknown event names are ignored. */
export function parseStreamEvent(event: string, payload: unknown): StreamEvent | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  switch (event) {
    case 'item': {
      if (typeof p.seq !== 'number' || !Number.isFinite(p.seq)) return null;
      if (typeof p.id !== 'string' && typeof p.id !== 'number') return null;
      const item: TranscriptItem = {
        seq: p.seq,
        id: String(p.id),
        type: typeof p.type === 'string' ? p.type : 'unknown',
        status: typeof p.status === 'string' ? p.status : '',
        data: p.data && typeof p.data === 'object' && !Array.isArray(p.data) ? (p.data as Record<string, unknown>) : {},
      };
      return { kind: 'item', item };
    }
    case 'delta': {
      if ((typeof p.item_id !== 'string' && typeof p.item_id !== 'number') || typeof p.field !== 'string' || typeof p.text !== 'string') return null;
      const delta: DeltaEvent = { item_id: String(p.item_id), field: p.field, text: p.text };
      return { kind: 'delta', delta };
    }
    case 'state': {
      const chat = p.chat as Chat | undefined;
      if (!chat || typeof chat !== 'object' || (typeof chat.id !== 'string' && typeof chat.id !== 'number')) return null;
      return { kind: 'state', chat };
    }
    default:
      return null;
  }
}
