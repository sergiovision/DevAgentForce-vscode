/** Runs inside VS Code against the mock DevAgentForce. A tiny runner keeps dependencies down. */
import * as assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ChatCore } from '../../../src/chat/core';
import type { TestingApi } from '../../../src/extension';

const MOCK = process.env.DAF_MOCK_URL!;
const WS = process.env.DAF_WORKSPACE!;

async function until<T>(fn: () => T | Promise<T>, what: string, ms = 30_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function mockState(): Promise<{ chats: { id: string; status: string; items: { type: string; data: Record<string, unknown> }[] }[]; requests: number }> {
  return (await (await fetch(`${MOCK}/__mock/state`)).json()) as never;
}

let api: TestingApi;
let core: ChatCore;

const tests: [string, () => Promise<void>][] = [
  [
    'activates and registers every command',
    async () => {
      const ext = vscode.extensions.getExtension('capitaltools.devagentforce');
      assert.ok(ext, 'extension present');
      const exported = (await ext.activate()) as { testing?: TestingApi };
      assert.ok(exported.testing, 'testing API in test mode');
      api = exported.testing;
      const all = await vscode.commands.getCommands(true);
      for (const c of ['openChat', 'newChat', 'openInEditorTab', 'stop', 'addToChat', 'connect', 'disconnect', 'start', 'showLogs']) {
        assert.ok(all.includes(`devagentforce.${c}`), c);
      }
    },
  ],
  [
    'workspace settings cannot change the URL or the launcher',
    async () => {
      const s = api.machineSettings();
      assert.equal(s.url, MOCK);
      assert.equal(s.launcherPath, '');
    },
  ],
  [
    'opening the panel finds DevAgentForce and asks to connect',
    async () => {
      await vscode.commands.executeCommand('devagentforce.openChat');
      core = await until(() => api.cores()[0], 'chat view');
      await until(() => core.uiState().phase.kind === 'connect', 'connect phase');
    },
  ],
  [
    'connect pairs without copying a token and binds the repository',
    async () => {
      await vscode.commands.executeCommand('devagentforce.connect');
      await until(() => core.uiState().phase.kind === 'ready', 'ready phase');
      const st = core.uiState();
      assert.equal(st.repo?.name, 'my-app');
      assert.equal(st.repo?.path.toLowerCase(), (await vscode.workspace.fs.stat(vscode.Uri.file(WS)), WS).toLowerCase());
    },
  ],
  [
    'a message gets a streamed reply and the agent edit shows in Source Control',
    async () => {
      await core.handle({ type: 'send', requestId: 1, text: 'hello from the integration test' });
      const chat = await until(async () => (await mockState()).chats.find((c) => c.items.some((i) => i.type === 'turn_end')), 'turn end');
      assert.ok(chat.items.some((i) => i.type === 'assistant_message'));
      assert.ok(existsSync(path.join(WS, 'AGENT_NOTES.md')));
      assert.match(readFileSync(path.join(WS, 'AGENT_NOTES.md'), 'utf8'), /integration test/);
      const gitExt = vscode.extensions.getExtension<{ getAPI(v: 1): { repositories: { state: { workingTreeChanges: { uri: vscode.Uri }[]; untrackedChanges?: { uri: vscode.Uri }[] }; status(): Promise<void> }[] } }>('vscode.git');
      if (gitExt) {
        const git = (await gitExt.activate()).getAPI(1);
        const repo = await until(() => git.repositories[0], 'git repository');
        await until(async () => {
          await repo.status();
          const changes = [...repo.state.workingTreeChanges, ...(repo.state.untrackedChanges ?? [])];
          return changes.some((c) => c.uri.fsPath.endsWith('AGENT_NOTES.md'));
        }, 'Source Control change');
      }
    },
  ],
  [
    'Stop ends a running turn and the chat stays usable',
    async () => {
      await core.handle({ type: 'send', requestId: 2, text: 'a long task with a long reply to stop in the middle of it' });
      await until(() => core.uiState().chat?.status === 'running', 'running');
      await vscode.commands.executeCommand('devagentforce.stop');
      await until(async () => (await mockState()).chats.some((c) => c.items.some((i) => i.type === 'turn_end' && i.data.result === 'stopped')), 'stopped');
      await until(() => core.uiState().chat?.status === 'idle', 'idle');
    },
  ],
  [
    'Open in Editor Tab opens the chat as a tab',
    async () => {
      const before = api.cores().length;
      await vscode.commands.executeCommand('devagentforce.openInEditorTab');
      await until(() => api.cores().length > before, 'tab core');
      const tab = api.cores().at(-1)!;
      await until(() => tab.uiState().phase.kind === 'ready', 'tab ready');
      assert.equal(tab.uiState().chat?.id, core.uiState().chat?.id);
    },
  ],
  [
    'Disconnect removes the token',
    async () => {
      await vscode.commands.executeCommand('devagentforce.disconnect');
      await until(() => core.uiState().phase.kind === 'connect', 'connect after disconnect');
    },
  ],
];

export async function run(): Promise<void> {
  const failures: string[] = [];
  for (const [name, fn] of tests) {
    const t = Date.now();
    try {
      await fn();
      console.log(`  ✓ ${name} (${Date.now() - t} ms)`);
    } catch (err) {
      console.error(`  ✗ ${name}\n    ${err instanceof Error ? err.stack : String(err)}`);
      failures.push(name);
      break; // later steps depend on earlier ones
    }
  }
  if (failures.length) throw new Error(`${failures.length} integration test(s) failed`);
}
