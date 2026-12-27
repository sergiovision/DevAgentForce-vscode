import { spawn } from 'node:child_process';
import { promises as fs, openSync, closeSync, mkdirSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ApiClient } from '../api/client';
import type { BackendResult } from '../chat/core';
import { machineSettings } from '../config';
import type { Logger } from '../log';
import type { TokenStore } from '../pairing/tokenStore';
import { discover, recordedUrl, type DiscoveryEnv } from './discovery';
import { tryFileLock } from './lock';
import { Starter } from './starter';

/** Finds, starts (when asked) and connects to the local DevAgentForce. */
export class Backend {
  private client: ApiClient | undefined;
  private readonly starter: Starter;
  private readonly launcherLog: string;

  constructor(
    private readonly tokens: TokenStore,
    private readonly log: Logger,
    logDir: string,
  ) {
    this.launcherLog = path.join(logDir, 'launcher.log');
    this.starter = new Starter({
      platform: process.platform,
      spawn: (command, args) => {
        let fd: number | 'ignore' = 'ignore';
        try {
          mkdirSync(logDir, { recursive: true });
          fd = openSync(this.launcherLog, 'a');
        } catch {
          fd = 'ignore';
        }
        try {
          return spawn(command, args, { detached: true, shell: false, windowsHide: true, stdio: ['ignore', fd, fd] });
        } finally {
          if (typeof fd === 'number') closeSync(fd);
        }
      },
      ping: (url) => new ApiClient({ baseUrl: url }).ping(),
      // The port may have been changed since launcher.json was written; the
      // launcher records the one it uses now.
      findElsewhere: async (url) => {
        const recorded = await recordedUrl(this.discoveryEnv());
        return recorded && recorded !== url && (await new ApiClient({ baseUrl: recorded }).ping()) ? recorded : null;
      },
      tryLock: () => tryFileLock(path.join(os.tmpdir(), 'devagentforce-vscode-start.lock')),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: Date.now,
      log: (line) => this.log.info(line),
    });
  }

  get launcherLogPath(): string {
    return this.launcherLog;
  }

  current(): ApiClient | undefined {
    return this.client;
  }

  private discoveryEnv(): DiscoveryEnv {
    return {
      platform: process.platform,
      home: os.homedir(),
      ...(process.env.LOCALAPPDATA ? { localAppData: process.env.LOCALAPPDATA } : {}),
      readFile: (p) => fs.readFile(p, 'utf8'),
      isFile: async (p) => {
        try {
          return (await fs.stat(p)).isFile();
        } catch {
          return false;
        }
      },
      ping: (url) => new ApiClient({ baseUrl: url }).ping(),
    };
  }

  private makeClient(url: string): ApiClient {
    const client: ApiClient = new ApiClient({ baseUrl: url, token: (): Promise<string | undefined> => this.tokens.get(client.origin) });
    this.client = client;
    return client;
  }

  async ensure(opts: { start: boolean; onProgress(message: string): void }): Promise<BackendResult> {
    const { url, launcherPath } = machineSettings();
    let found;
    try {
      found = await discover(url, launcherPath, this.discoveryEnv());
    } catch (err) {
      return { kind: 'offline', message: err instanceof Error ? err.message : String(err) };
    }
    if (found.kind === 'running') return { kind: 'ready', client: this.makeClient(found.url) };
    if (found.kind === 'not_installed') return { kind: 'not_installed' };
    if (!opts.start) return { kind: 'offline', message: 'DevAgentForce is not running.' };

    this.log.info(`Launcher: ${found.launcher}`);
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'DevAgentForce', cancellable: false },
      (progress) =>
        this.starter.start(found.url, found.launcher, (message) => {
          progress.report({ message });
          opts.onProgress(message);
        }),
    );
    if (!result.ok) {
      this.log.warn(`Start failed: ${result.reason}`);
      void vscode.window.showErrorMessage(`DevAgentForce did not start. ${result.reason}`, 'Retry', 'Show logs').then((pick) => {
        if (pick === 'Retry') void vscode.commands.executeCommand('devagentforce.start');
        if (pick === 'Show logs') void vscode.commands.executeCommand('devagentforce.showLogs');
      });
      return { kind: 'start_failed', reason: result.reason };
    }
    return { kind: 'ready', client: this.makeClient(result.url ?? found.url) };
  }
}
