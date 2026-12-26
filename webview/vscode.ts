import type { WebviewToHost } from '../src/shared/protocol';

interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

const api: VsCodeApi =
  typeof acquireVsCodeApi === 'function'
    ? acquireVsCodeApi()
    : { postMessage: () => undefined, getState: () => undefined, setState: () => undefined };

export function send(msg: WebviewToHost): void {
  api.postMessage(msg);
}

export interface SavedState {
  draft?: string;
  chatId?: string;
  repoPath?: string;
}

export function loadState(): SavedState {
  const s = api.getState();
  return s && typeof s === 'object' ? (s as SavedState) : {};
}

export function saveState(patch: SavedState): void {
  api.setState({ ...loadState(), ...patch });
}
