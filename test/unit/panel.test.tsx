// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostToWebview, UiState } from '../../src/shared/protocol';

const posted: unknown[] = [];
(globalThis as Record<string, unknown>).acquireVsCodeApi = () => ({ postMessage: (m: unknown) => posted.push(m), getState: () => undefined, setState: () => undefined });
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const { App } = await import('../../webview/App');

function ui(over: Partial<UiState> = {}): UiState {
  return {
    phase: { kind: 'ready' },
    trusted: true,
    repo: { name: 'my-app', path: '/w/my-app' },
    chat: { id: '1', title: 'Chat', status: 'idle', waitingReason: null, vendor: null, model: null, billing: null, profileId: null },
    chats: [],
    connection: 'open',
    unauthorized: false,
    edition: 'free',
    features: { subscription_billing: false, parallel_chats: false, live_steering: false, named_profiles: false },
    upgradeUrl: 'https://capitaltools.app/devagentforce/pro',
    freeLimitWait: false,
    options: [],
    selectedKey: null,
    chips: [],
    pending: [],
    error: null,
    notice: null,
    sendWithModifierEnter: false,
    isTab: false,
    ...over,
  };
}

let root: Root;
let host: HTMLDivElement;
const nextFrame = () => act(() => new Promise<void>((r) => setTimeout(r, 120)));
const deliver = (m: HostToWebview) => act(() => window.dispatchEvent(new MessageEvent('message', { data: m })));

beforeEach(async () => {
  posted.length = 0;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<App />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function type(text: string) {
  const ta = host.querySelector('textarea')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(ta, text);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return ta;
}
const key = (el: Element, k: string, mods: KeyboardEventInit = {}) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods }));
  });
const sends = () => posted.filter((m) => (m as { type: string }).type === 'send');

describe('chat panel', () => {
  it('names the repository in the header with the full path on hover', () => {
    deliver({ type: 'state', state: ui() });
    const repo = host.querySelector('.repo')!;
    expect(repo.textContent).toBe('Repository: my-app');
    expect(repo.getAttribute('title')).toBe('/w/my-app');
  });

  it('Enter sends and Shift+Enter does not', () => {
    deliver({ type: 'state', state: ui() });
    const ta = type('hello');
    key(ta, 'Enter', { shiftKey: true });
    expect(sends()).toHaveLength(0);
    key(ta, 'Enter');
    expect(sends()).toEqual([{ type: 'send', requestId: expect.any(Number), text: 'hello' }]);
  });

  it('with the modifier setting, only Ctrl/Cmd+Enter sends', () => {
    deliver({ type: 'state', state: ui({ sendWithModifierEnter: true }) });
    const ta = type('hello');
    key(ta, 'Enter');
    expect(sends()).toHaveLength(0);
    key(ta, 'Enter', { ctrlKey: true, metaKey: true });
    expect(sends()).toHaveLength(1);
  });

  it('Escape stops a running turn and Stop is visible', () => {
    deliver({ type: 'state', state: ui({ chat: { ...ui().chat!, status: 'running' } }) });
    expect(host.querySelector('button.stop')?.getAttribute('aria-label')).toMatch(/Stop/);
    key(host.querySelector('textarea')!, 'Escape');
    expect(posted).toContainEqual({ type: 'stop' });
    expect(host.textContent).toMatch(/Live delivery is in Pro/);
  });

  it('shows the server reason when a chat waits, plus one Pro line on Free', () => {
    deliver({ type: 'state', state: ui({ chat: { ...ui().chat!, status: 'queued', waitingReason: 'Another chat is running.' }, freeLimitWait: true }) });
    const w = host.querySelector('.waiting')!;
    expect(w.textContent).toContain('Another chat is running.');
    expect(w.textContent).toContain('Pro can run several chats');
  });

  it('renders agent Markdown sanitized and live deltas', async () => {
    deliver({ type: 'state', state: ui() });
    deliver({ type: 'transcriptReset', items: [{ id: 'a', type: 'assistant_message', status: 'in_progress', data: { text: '' } }] });
    deliver({ type: 'delta', itemId: 'a', field: 'text', text: 'Hi <img src=x onerror=alert(1)> **there**' });
    await nextFrame();
    const md = host.querySelector('.md')!;
    expect(md.querySelector('img')).toBeNull();
    expect(md.querySelector('strong')?.textContent).toBe('there');
  });

  it('applies a burst of deltas together, in order, before the next item', async () => {
    deliver({ type: 'state', state: ui() });
    deliver({ type: 'transcriptReset', items: [{ id: 'a', type: 'assistant_message', status: 'in_progress', data: { text: '' } }] });
    for (const t of ['one ', 'two ', 'three']) deliver({ type: 'delta', itemId: 'a', field: 'text', text: t });
    await nextFrame();
    expect(host.querySelector('.md')?.textContent).toContain('one two three');
    deliver({ type: 'delta', itemId: 'a', field: 'text', text: ' four' });
    // A non-delta message flushes queued text first, so nothing is lost or reordered.
    deliver({ type: 'items', items: [{ id: 'b', type: 'notice', status: 'completed', data: { text: 'next' } }] });
    expect(host.querySelector('.md')?.textContent).toContain('one two three four');
    expect(host.querySelector('.item.notice')?.textContent).toBe('next');
  });

  it('every button has an accessible name', () => {
    deliver({ type: 'state', state: ui({ chips: [{ id: 'auto', kind: 'file', label: 'a.ts', title: 'src/a.ts', auto: true }] }) });
    for (const b of host.querySelectorAll('button')) expect((b.getAttribute('aria-label') ?? b.textContent ?? '').trim(), b.outerHTML).not.toBe('');
    expect(host.querySelector('textarea')?.getAttribute('aria-label')).toMatch(/Message/);
  });

  it('never calls fetch', () => {
    const f = vi.spyOn(globalThis, 'fetch');
    deliver({ type: 'state', state: ui() });
    key(type('x'), 'Enter');
    expect(f).not.toHaveBeenCalled();
  });
});
