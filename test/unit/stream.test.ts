import { afterEach, describe, expect, it } from 'vitest';
import { ApiClient } from '../../src/api/client';
import type { ApiError } from '../../src/api/errors';
import { ChatStream, parseStreamEvent, type ConnectionState } from '../../src/api/stream';
import type { StreamEvent } from '../../src/api/types';
import { Transcript } from '../../src/chat/transcript';
import { startMockServer, type MockDevAgentForce } from '../mock-server/server';

let mock: MockDevAgentForce | undefined;
afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

const until = async (cond: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

async function setup(opts = {}) {
  mock = await startMockServer({ tickMs: 5, writeFiles: false, ...opts });
  const token = mock.issueToken();
  const repo = mock.addRepo('/tmp/does-not-matter');
  const client = new ApiClient({ baseUrl: mock.url, token: async () => token });
  const chat = await client.createChat(repo.id);
  return { client, chat, token };
}

function follow(client: ApiClient, chatId: string | number, opts: { after?: number } = {}) {
  const t = new Transcript();
  const events: StreamEvent[] = [];
  const states: ConnectionState[] = [];
  let connects = 0;
  let fatal: ApiError | undefined;
  const s = new ChatStream(
    client,
    chatId,
    {
      onEvent: (ev) => {
        events.push(ev);
        if (ev.kind === 'item') t.upsert(ev.item);
        if (ev.kind === 'delta') t.delta(ev.delta);
      },
      onConnected: () => {
        connects++;
        t.resetLive();
      },
      onConnection: (st) => states.push(st),
      onFatal: (e) => (fatal = e),
    },
    { backoff: [20, 40], sleep: (ms) => new Promise((r) => setTimeout(r, ms)), ...opts },
  );
  void s.start();
  return { s, t, events, states, get connects() { return connects; }, get fatal() { return fatal; } };
}

describe('ChatStream', () => {
  it('keeps an item published after a newer one, and drops stale copies', async () => {
    const sse = [
      'event: item\ndata: {"seq":5,"id":"tool","type":"tool_call","status":"running","data":{}}\n\n',
      // Stored before the tool call, published after it.
      'event: item\ndata: {"seq":4,"id":"text","type":"assistant_message","status":"running","data":{}}\n\n',
      'event: delta\ndata: {"item_id":"text","field":"text","text":"Hello"}\n\n',
      'event: item\ndata: {"seq":6,"id":"text","type":"assistant_message","status":"completed","data":{"text":"Hello"}}\n\n',
      // A stale copy of an item already seen at a newer seq.
      'event: item\ndata: {"seq":4,"id":"text","type":"assistant_message","status":"running","data":{}}\n\n',
    ].join('');
    const fetchImpl = async () =>
      new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); } }), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    const client = new ApiClient({ baseUrl: 'http://127.0.0.1:1', fetch: fetchImpl });
    const f = follow(client, 1);
    await until(() => f.events.filter((e) => e.kind === 'item').length >= 3);
    await new Promise((r) => setTimeout(r, 20));
    const items = f.events.flatMap((e) => (e.kind === 'item' ? [`${e.item.id}@${e.item.seq}`] : []));
    expect(items).toEqual(['tool@5', 'text@4', 'text@6']);
    expect(f.s.lastSeq).toBe(6);
    expect(f.t.get('text')?.data.text).toBe('Hello');
    f.s.dispose();
  });

  it('backs off when the server accepts and closes at once', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      return new Response(new ReadableStream({ start(c) { c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    const client = new ApiClient({ baseUrl: 'http://127.0.0.1:1', fetch: fetchImpl });
    const f = follow(client, 1);
    await until(() => f.states.includes('offline'));
    expect(calls).toBeGreaterThanOrEqual(2);
    f.s.dispose();
  });

  it('receives state, items and live text', async () => {
    const { client, chat } = await setup();
    const f = follow(client, chat.id);
    await until(() => f.events.some((e) => e.kind === 'state'));
    await client.sendMessage(chat.id, { client_message_id: 'm1', text: 'hello' });
    await until(() => f.t.list().some((i) => i.type === 'turn_end'));
    expect(f.events.some((e) => e.kind === 'delta')).toBe(true);
    const answer = f.t.list().find((i) => i.type === 'assistant_message');
    expect(answer?.status).toBe('completed');
    expect(String(answer?.data.text)).toContain('Mock reply to');
    f.s.dispose();
  });

  it('reconnects with the last seq after a drop: no lost or repeated items, correct live text', async () => {
    const { client, chat } = await setup({ tickMs: 15 });
    const f = follow(client, chat.id);
    await until(() => f.connects === 1);
    await client.sendMessage(chat.id, { client_message_id: 'm1', text: 'a fairly long message to stream for a while' });
    // Drop the connection in the middle of the answer, twice.
    await until(() => f.t.list().some((i) => i.type === 'assistant_message'));
    await new Promise((r) => setTimeout(r, 40));
    mock!.dropStreams();
    await until(() => f.connects === 2);
    await new Promise((r) => setTimeout(r, 30));
    mock!.dropStreams();
    await until(() => f.t.list().some((i) => i.type === 'turn_end'), 10_000);

    // Every stored item arrived exactly once per seq, in order.
    const seqs = f.events.filter((e) => e.kind === 'item').map((e) => (e.kind === 'item' ? e.item.seq : 0));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    const server = [...mock!.chats.get(String(chat.id))!.items].map((i) => i.id);
    expect(f.t.list().map((i) => i.id).sort()).toEqual([...server].sort());
    const answer = f.t.list().find((i) => i.type === 'assistant_message')!;
    expect(answer.data.text).toBe(mock!.chats.get(String(chat.id))!.items.find((i) => i.id === answer.id)!.data.text);
    expect(f.connects).toBeGreaterThanOrEqual(3);
    f.s.dispose();
  });

  it('resumes after a given seq without replaying older items', async () => {
    const { client, chat } = await setup();
    await client.sendMessage(chat.id, { client_message_id: 'm1', text: 'one' });
    await until(() => mock!.chats.get(String(chat.id))!.status === 'idle' && mock!.chats.get(String(chat.id))!.items.some((i) => i.type === 'turn_end'));
    const f = follow(client, chat.id, { after: 3 });
    await until(() => f.t.list().some((i) => i.type === 'turn_end'));
    expect(f.events.filter((e) => e.kind === 'item').every((e) => e.kind === 'item' && e.item.seq > 3)).toBe(true);
    f.s.dispose();
  });

  it('shows offline while the server is gone and recovers', async () => {
    const { client, chat } = await setup();
    const f = follow(client, chat.id);
    await until(() => f.connects === 1);
    const port = Number(new URL(mock!.url).port);
    const tokens = mock!.tokens;
    const repos = mock!.repos;
    const chats = mock!.chats;
    await mock!.close();
    await until(() => f.states.includes('offline'));
    mock = await startMockServer({ tickMs: 5, port });
    mock.tokens = tokens;
    mock.repos = repos;
    mock.chats = chats;
    await until(() => f.connects === 2, 8_000);
    expect(f.states.at(-1)).toBe('open');
    f.s.dispose();
  });

  it('kick() reconnects at once while waiting out a long backoff', async () => {
    let calls = 0;
    const fetchImpl = async (): Promise<Response> => {
      calls++;
      throw new TypeError('fetch failed');
    };
    const s = new ChatStream(new ApiClient({ baseUrl: 'http://127.0.0.1:1', fetch: fetchImpl }), 1, { onEvent() {}, onConnected() {}, onConnection() {}, onFatal() {} }, { backoff: [60_000] });
    void s.start();
    await until(() => calls === 1);
    await new Promise((r) => setTimeout(r, 20));
    s.kick();
    await until(() => calls === 2, 1_000);
    s.dispose();
  });

  it('retries when the server accepts the request but never answers', async () => {
    let calls = 0;
    const fetchImpl = (_u: string, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => {
        calls++;
        init!.signal!.addEventListener('abort', () => rej(new Error('aborted')));
      });
    const s = new ChatStream(new ApiClient({ baseUrl: 'http://127.0.0.1:1', fetch: fetchImpl }), 1, { onEvent() {}, onConnected() {}, onConnection() {}, onFatal() {} }, { backoff: [5], idleTimeoutMs: 30 });
    void s.start();
    await until(() => calls >= 2, 1_000);
    s.dispose();
  });

  it('stops on 401 and reports it', async () => {
    const { client, chat } = await setup();
    mock!.tokens.clear();
    const f = follow(client, chat.id);
    await until(() => f.fatal !== undefined);
    expect(f.fatal?.isUnauthorized).toBe(true);
    f.s.dispose();
  });

  it('validates event payloads', () => {
    expect(parseStreamEvent('item', { seq: 'x', id: 'a' })).toBeNull();
    expect(parseStreamEvent('delta', { item_id: 'a', field: 'text' })).toBeNull();
    expect(parseStreamEvent('bogus', {})).toBeNull();
    expect(parseStreamEvent('item', { seq: 2, id: 7, type: 'x', status: 'completed', data: [] })).toEqual({
      kind: 'item',
      item: { seq: 2, id: '7', type: 'x', status: 'completed', data: {} },
    });
  });
});
