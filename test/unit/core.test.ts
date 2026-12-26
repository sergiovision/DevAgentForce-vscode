import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiClient } from '../../src/api/client';
import { ChatCore, type ChatEnv, type ContextCandidate } from '../../src/chat/core';
import { pair } from '../../src/pairing/pairing';
import { bindFolder } from '../../src/repo/binding';
import { findGitRoot } from '../../src/repo/git';
import type { HostToWebview, UiState } from '../../src/shared/protocol';
import { startMockServer, type MockDevAgentForce } from '../mock-server/server';

const until = async (cond: () => boolean, ms = 8_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

let mock: MockDevAgentForce;
let dir: string;
let repo: string;

beforeEach(async () => {
  mock = await startMockServer({ tickMs: 5, edition: 'free' });
  dir = mkdtempSync(path.join(tmpdir(), 'daf-core-'));
  repo = path.join(dir, 'my-app');
  mkdirSync(path.join(repo, '.git'), { recursive: true });
  mkdirSync(path.join(repo, 'src'));
  writeFileSync(path.join(repo, 'src', 'a.ts'), 'export {}\n');
  writeFileSync(path.join(dir, 'secret.txt'), 'outside\n');
});
const cores: ChatCore[] = [];
afterEach(async () => {
  cores.splice(0).forEach((c) => c.dispose());
  await mock.close();
  rmSync(dir, { recursive: true, force: true });
});

function harness(opts: { trusted?: boolean; editor?: ContextCandidate } = {}) {
  let token: string | undefined;
  const posted: HostToWebview[] = [];
  const store = new Map<string, unknown>();
  const opened: string[] = [];
  const external: string[] = [];
  const client = new ApiClient({ baseUrl: mock.url, token: async () => token });
  const env: ChatEnv = {
    clientName: 'test',
    trusted: () => opts.trusted ?? true,
    unsupportedReason: () => undefined,
    settings: () => ({ autoStart: true, autoSave: true, attachOpenFile: true, sendWithModifierEnter: false }),
    backend: async () => ({ kind: 'ready', client }),
    hasToken: async () => !!token,
    pair: async (c, onCode, signal) => {
      const r = await pair(c, { clientName: 'test', onCode, signal, sleep: (_ms, s) => new Promise((res) => { mock.approveAll(); const t = setTimeout(res, 5); s.addEventListener('abort', () => { clearTimeout(t); res(); }); }) });
      if (r.kind === 'approved') token = r.token;
      return r;
    },
    forgetToken: async () => {
      token = undefined;
    },
    bind: (c, fixed) => bindFolder(fixed ?? repo, { findGitRoot, readRemote: async () => 'https://u:pw@example.com/o/my-app.git', match: (p, r) => c.matchRepo(p, r) }),
    chooseFolder: async () => undefined,
    confirmAddFolder: async () => true,
    initRepo: async () => undefined,
    saveDirty: async () => undefined,
    editorContext: async () => opts.editor,
    listFiles: async () => ['src/a.ts', 'README.md'],
    openChangedFile: async (_root, rel) => {
      opened.push(rel);
    },
    openExternal: async (u) => {
      external.push(u);
    },
    copy: async () => undefined,
    showLogs: () => undefined,
    openInTab: () => undefined,
    storageGet: <T,>(k: string) => store.get(k) as T | undefined,
    storageSet: async (k, v) => {
      store.set(k, v);
    },
    report: () => undefined,
    log: () => undefined,
  };
  const core = new ChatCore(env, { isTab: false });
  cores.push(core);
  core.attach((m) => posted.push(JSON.parse(JSON.stringify(m)) as HostToWebview));
  const state = (): UiState => (posted.filter((m) => m.type === 'state').at(-1) as { state: UiState }).state;
  return { core, posted, state, opened, external, getToken: () => token };
}

async function connectAndBind(h: ReturnType<typeof harness>) {
  await h.core.handle({ type: 'ready' });
  expect(h.state().phase.kind).toBe('connect');
  await h.core.handle({ type: 'action', action: 'connect' });
  await until(() => h.state().phase.kind === 'unknown_repo');
  await h.core.handle({ type: 'action', action: 'addFolder' });
  await until(() => h.state().phase.kind === 'ready');
}

describe('ChatCore', () => {
  it('runs connect → add folder → send → reply, and the panel never receives the token', async () => {
    const h = harness({ editor: { kind: 'file', path: 'src/a.ts' } });
    await connectAndBind(h);
    expect(h.state().repo).toEqual({ name: 'my-app', path: repo });
    expect(h.state().chips.map((c) => c.label)).toEqual(['a.ts']);

    await h.core.handle({ type: 'send', requestId: 1, text: 'hello agent' });
    await until(() => h.posted.some((m) => m.type === 'items' && m.items.some((i) => i.type === 'turn_end')));
    expect(h.posted.find((m) => m.type === 'sendResult')).toEqual({ type: 'sendResult', requestId: 1, ok: true });
    expect(h.posted.some((m) => m.type === 'delta')).toBe(true);

    // Also exercise error and Pro paths so their messages are covered.
    await h.core.handle({ type: 'selectModel', key: 'm:mockai/mock-large/subscription' });
    await h.core.handle({ type: 'proInfo', feature: 'parallel_chats' });
    mock.tokens.clear();
    await h.core.handle({ type: 'send', requestId: 2, text: 'after revoke' });

    const token = h.getToken();
    expect(token).toMatch(/^dfe_/);
    const everything = JSON.stringify(h.posted);
    expect(everything).not.toContain(token!);
    expect(everything).not.toContain(token!.slice(4));
    expect(everything).not.toMatch(/Bearer/i);
    expect(everything).not.toContain('pw@');
    // The server got the remote without credentials.
    const match = mock.requests.find((r) => r.path === '/api/client/repos/match');
    expect(match?.body).toEqual({ path: repo, remote: 'https://example.com/o/my-app.git' });
    // 401 keeps the draft and offers Reconnect.
    expect(h.posted.filter((m) => m.type === 'sendResult').at(-1)).toMatchObject({ requestId: 2, ok: false });
    expect(h.state().unauthorized).toBe(true);
  });

  it('refuses panel paths outside the repository', async () => {
    const h = harness();
    await connectAndBind(h);
    for (const p of ['../secret.txt', path.join(dir, 'secret.txt'), '/etc/passwd', 'src/../../secret.txt', '.git/config']) {
      await h.core.handle({ type: 'addFile', path: p });
      expect(h.state().chips).toEqual([]);
      await h.core.handle({ type: 'openFile', path: p });
    }
    expect(h.opened).toEqual([]);
    await h.core.handle({ type: 'addFile', path: 'src/a.ts' });
    expect(h.state().chips.map((c) => c.title)).toEqual(['src/a.ts']);
    await h.core.handle({ type: 'openFile', path: 'src/a.ts' });
    expect(h.opened).toEqual(['src/a.ts']);
  });

  it('ignores malformed panel messages and opens only http(s) links', async () => {
    const h = harness();
    await connectAndBind(h);
    const before = h.posted.length;
    await h.core.handle({ type: 'action', action: 'rm -rf' });
    await h.core.handle({ type: 'openLink', url: 'command:workbench.action.terminal.new' });
    await h.core.handle({ type: 'openLink', url: 'file:///etc/passwd' });
    expect(h.external).toEqual([]);
    expect(h.posted.length).toBe(before);
  });

  it('does not send in an untrusted workspace', async () => {
    const h = harness({ trusted: false });
    await h.core.handle({ type: 'ready' });
    await h.core.handle({ type: 'send', requestId: 9, text: 'hi' });
    expect(h.posted.find((m) => m.type === 'sendResult')).toMatchObject({ ok: false });
    expect(mock.requests.some((r) => r.path.endsWith('/messages'))).toBe(false);
  });

  it('on Free, locked options are visible and a second chat shows why it waits', async () => {
    mock.opts.tickMs = 30;
    const h = harness();
    await connectAndBind(h);
    const locked = h.state().options.filter((o) => o.locked);
    expect(locked.map((o) => o.locked).sort()).toEqual(['named_profiles', 'subscription_billing']);
    await h.core.handle({ type: 'selectModel', key: locked[0]!.key });
    expect(h.state().notice).toMatch(/Pro feature/);

    await h.core.handle({ type: 'send', requestId: 1, text: 'first chat, long running' });
    await h.core.handle({ type: 'newChat' });
    await h.core.handle({ type: 'send', requestId: 2, text: 'second chat' });
    await until(() => h.state().chat?.status === 'queued');
    expect(h.state().chat?.waitingReason).toMatch(/Free runs one chat/);
    expect(h.state().freeLimitWait).toBe(true);
  });

  it('on Pro, two chats run together', async () => {
    mock.opts.edition = 'pro';
    mock.opts.tickMs = 30;
    const h = harness();
    await connectAndBind(h);
    expect(h.state().options.some((o) => o.locked)).toBe(false);
    await h.core.handle({ type: 'send', requestId: 1, text: 'first' });
    await h.core.handle({ type: 'newChat' });
    await h.core.handle({ type: 'send', requestId: 2, text: 'second' });
    await until(() => [...mock.chats.values()].filter((c) => c.status === 'running').length === 2);
  });

  it('a message during a turn reports live (Pro) delivery', async () => {
    mock.opts.edition = 'pro';
    mock.opts.tickMs = 30;
    const h = harness();
    await connectAndBind(h);
    await h.core.handle({ type: 'send', requestId: 1, text: 'first' });
    await until(() => h.state().chat?.status === 'running');
    await h.core.handle({ type: 'send', requestId: 2, text: 'steer' });
    const steer = [...mock.chats.values()][0]!.items.find((i) => i.data.text === 'steer');
    expect(steer?.data.delivery).toBe('live');
  });

  it('stop ends the turn and the chat stays usable', async () => {
    mock.opts.tickMs = 30;
    const h = harness();
    await connectAndBind(h);
    await h.core.handle({ type: 'send', requestId: 1, text: 'please run for a while with many words in the reply' });
    await until(() => h.state().chat?.status === 'running');
    await h.core.handle({ type: 'stop' });
    await until(() => h.posted.some((m) => m.type === 'items' && m.items.some((i) => i.type === 'turn_end' && i.data.result === 'stopped')));
    await until(() => h.state().chat?.status === 'idle');
    await h.core.handle({ type: 'send', requestId: 2, text: 'again' });
    await until(() => h.posted.some((m) => m.type === 'sendResult' && m.requestId === 2 && m.ok));
  });
});
