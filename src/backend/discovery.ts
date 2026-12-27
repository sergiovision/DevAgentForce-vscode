import * as path from 'node:path';
import { loopbackOrigin } from '../api/loopback';

export const DEFAULT_URL = 'http://127.0.0.1:3200';
export const INSTALL_URL = 'https://capitaltools.app/devagentforce';

export type Discovery =
  | { kind: 'running'; url: string }
  | { kind: 'startable'; url: string; launcher: string }
  | { kind: 'not_installed'; url: string };

export interface DiscoveryEnv {
  platform: NodeJS.Platform;
  home: string;
  localAppData?: string;
  readFile(p: string): Promise<string>;
  isFile(p: string): Promise<boolean>;
  /** Resolves true when `GET {url}/api/version` answers. */
  ping(url: string): Promise<boolean>;
}

export interface LauncherFile {
  schema?: unknown;
  launcher?: string;
  port?: number;
  version?: string;
}

export function launcherFilePath(home: string, pathApi: path.PlatformPath = path): string {
  return pathApi.join(home, '.devagentforce', 'run', 'launcher.json');
}

/** The places a launcher is installed by default, most specific first. */
export function defaultLaunchers(env: Pick<DiscoveryEnv, 'platform' | 'home' | 'localAppData'>): string[] {
  if (env.platform === 'win32') {
    const p = path.win32;
    const base = env.localAppData || p.join(env.home, 'AppData', 'Local');
    return [p.join(base, 'DevAgentForce', 'runtime', 'devagentforce.ps1')];
  }
  const p = path.posix;
  const out = [p.join(env.home, '.local', 'share', 'devagentforce', 'runtime', 'devagentforce')];
  if (env.platform === 'darwin') out.push('/Applications/DevAgentForce.app/Contents/Resources/runtime/devagentforce');
  return out;
}

export function parseLauncherFile(text: string): LauncherFile | null {
  try {
    const v = JSON.parse(text) as unknown;
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    const out: LauncherFile = { schema: o.schema };
    if (typeof o.launcher === 'string' && o.launcher) out.launcher = o.launcher;
    if (typeof o.port === 'number' && Number.isInteger(o.port) && o.port > 0 && o.port < 65536) out.port = o.port;
    if (typeof o.version === 'string') out.version = o.version;
    return out;
  } catch {
    return null;
  }
}

/** The address in `~/.devagentforce/run/launcher.json`, or null. */
export async function recordedUrl(env: Pick<DiscoveryEnv, 'platform' | 'home' | 'readFile'>): Promise<string | null> {
  const file = await readLauncherFile(env);
  return file?.port ? `http://127.0.0.1:${file.port}` : null;
}

async function readLauncherFile(env: Pick<DiscoveryEnv, 'platform' | 'home' | 'readFile'>): Promise<LauncherFile | null> {
  try {
    return parseLauncherFile(await env.readFile(launcherFilePath(env.home, env.platform === 'win32' ? path.win32 : path.posix)));
  } catch {
    return null;
  }
}

/**
 * Finds DevAgentForce: the configured URL if it answers, else the port and
 * launcher from `~/.devagentforce/run/launcher.json`, else a launcher in a
 * default location. Never starts anything.
 */
export async function discover(configuredUrl: string, launcherSetting: string, env: DiscoveryEnv): Promise<Discovery> {
  const configured = loopbackOrigin(configuredUrl) ?? DEFAULT_URL;
  if (await env.ping(configured)) return { kind: 'running', url: configured };

  const file = await readLauncherFile(env);
  let url = configured;
  if (file?.port) {
    const fromFile = `http://127.0.0.1:${file.port}`;
    if (fromFile !== configured && (await env.ping(fromFile))) return { kind: 'running', url: fromFile };
    url = fromFile;
  }

  const candidates: string[] = [];
  if (launcherSetting.trim()) candidates.push(launcherSetting.trim());
  if (file?.launcher) candidates.push(file.launcher);
  candidates.push(...defaultLaunchers(env));
  for (const c of candidates) {
    if (await env.isFile(c)) return { kind: 'startable', url, launcher: c };
  }
  return { kind: 'not_installed', url };
}

/** The process to run for `<launcher> start`, never through a shell string. */
export function launchCommand(launcher: string, platform: NodeJS.Platform): { command: string; args: string[] } {
  if (platform === 'win32' && launcher.toLowerCase().endsWith('.ps1')) {
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', launcher, 'start'],
    };
  }
  return { command: launcher, args: ['start'] };
}
