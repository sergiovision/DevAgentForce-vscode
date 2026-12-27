/**
 * Which DevAgentForce this extension works with, and which extension a
 * DevAgentForce works with. Both sides state a range; the check below says
 * which one needs updating when the ranges do not meet.
 */
import { SUPPORTED_API_VERSION, type ClientStatus } from './types';

/** The oldest editor API this extension still speaks. */
export const MIN_API_VERSION = 1;

/**
 * The oldest DevAgentForce release this extension is built and tested
 * against. Raise it when the extension starts to rely on a server fix or route.
 */
export const MIN_SERVER_VERSION = '2.0.278';

/** Where a newer extension is published (marketplace publishing is off for now). */
export const EXTENSION_RELEASES_URL = 'https://github.com/sergiovision/DevAgentForce-vscode/releases/latest';
/** Where a newer DevAgentForce is downloaded. */
export const SERVER_DOWNLOAD_URL = 'https://capitaltools.app/devagentforce';

export type UpdateTarget = 'extension' | 'server';

export type Compatibility = { ok: true } | { ok: false; update: UpdateTarget; message: string };

/** `major.minor.patch` from a version such as `2.0.278`, `v2.0.278-mock` or `2.0.278.production`; null when there is none. */
export function parseVersion(v: unknown): [number, number, number] | null {
  if (typeof v !== 'string') return null;
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Negative when `a` is older than `b`, 0 when equal, positive when newer. Null when either is not a version. */
export function compareVersions(a: unknown, b: unknown): number | null {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  const [a0, a1, a2] = x;
  const [b0, b1, b2] = y;
  return a0 - b0 || a1 - b1 || a2 - b2;
}

/**
 * Decides whether this extension and the DevAgentForce that answered can work
 * together. A missing or unreadable version on either side is not held
 * against it: a development build reports `0.0.0` or nothing at all.
 */
export function checkCompatibility(status: ClientStatus, extensionVersion: string): Compatibility {
  const server = status.version ? `DevAgentForce ${status.version}` : 'This DevAgentForce';
  const apiVersion = status.api_version;
  // Older servers do not state the oldest API they serve; they serve only their own.
  const serverMinApi = typeof status.min_api_version === 'number' ? status.min_api_version : apiVersion;

  if (serverMinApi > SUPPORTED_API_VERSION) {
    return {
      ok: false,
      update: 'extension',
      message: `${server} speaks a newer editor API (version ${serverMinApi}) than this extension (version ${SUPPORTED_API_VERSION}). Update the DevAgentForce extension.`,
    };
  }
  if (apiVersion < MIN_API_VERSION) {
    return {
      ok: false,
      update: 'server',
      message: `${server} speaks an older editor API (version ${apiVersion}) than this extension needs (version ${MIN_API_VERSION}). Update DevAgentForce to ${MIN_SERVER_VERSION} or newer.`,
    };
  }
  const needsExtension = status.min_extension_version;
  const extensionCmp = compareVersions(extensionVersion, needsExtension);
  if (extensionCmp !== null && extensionCmp < 0) {
    return {
      ok: false,
      update: 'extension',
      message: `${server} needs DevAgentForce extension ${needsExtension} or newer; this one is ${extensionVersion}. Update the DevAgentForce extension.`,
    };
  }
  const serverVersion = parseVersion(status.version);
  const isDevBuild = !serverVersion || serverVersion.every((n) => n === 0);
  const serverCmp = compareVersions(status.version, MIN_SERVER_VERSION);
  if (!isDevBuild && serverCmp !== null && serverCmp < 0) {
    return {
      ok: false,
      update: 'server',
      message: `This extension needs DevAgentForce ${MIN_SERVER_VERSION} or newer; this machine runs ${status.version}. Update DevAgentForce.`,
    };
  }
  return { ok: true };
}
