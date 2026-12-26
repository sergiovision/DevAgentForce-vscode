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
