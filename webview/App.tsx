import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { HostToWebview, Phase, UiState } from '../src/shared/protocol';
import { Composer } from './Composer';
import { emptyStore, reduce, type Store } from './store';
import { Transcript } from './Transcript';
import { saveState, send } from './vscode';

type Listener = (m: HostToWebview) => void;

export function App() {
  const [store, setStore] = useState<Store>(emptyStore);
  const listeners = useRef(new Set<Listener>());

  useEffect(() => {
    // Live text comes as many small deltas. Rendering after each one makes the
    // webview fall behind the agent, so deltas are applied together once per
    // frame. A reconnect's reset waits with them, so resent text replaces the
    // old without a blank frame. Any other message flushes the queue first,
    // keeping the order.
    let queued: HostToWebview[] = [];
    let frame: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (timer !== undefined) clearTimeout(timer);
      frame = timer = undefined;
      if (queued.length === 0) return;
      const batch = queued;
      queued = [];
      setStore((s) => batch.reduce(reduce, s));
    };
    const schedule = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(flush);
      // A hidden webview gets no frames: do not hold text back for long.
      timer = setTimeout(flush, 100);
    };
    const onMessage = (e: MessageEvent) => {
      const m = e.data as HostToWebview;
      if (!m || typeof m !== 'object' || typeof (m as { type?: unknown }).type !== 'string') return;
      queued.push(m);
      if (m.type === 'delta' || m.type === 'liveReset') schedule();
      else flush();
      listeners.current.forEach((l) => l(m));
      if (m.type === 'state') {
        const patch: { chatId?: string; repoPath?: string } = {};
        if (m.state.chat) patch.chatId = m.state.chat.id;
        if (m.state.repo) patch.repoPath = m.state.repo.path;
        saveState(patch);
      }
    };
    window.addEventListener('message', onMessage);
    send({ type: 'ready' });
    return () => {
      window.removeEventListener('message', onMessage);
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, []);

  const onHostMessage = useCallback((fn: Listener) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  }, []);

  const state = store.state;
  if (!state) return <div className="center muted">Loading…</div>;

  return (
    <div className="app">
      <Header state={state} />
      <Banners state={state} />
      {state.phase.kind === 'ready' ? (
        <>
          <Transcript order={store.order} items={store.items} live={store.live} pending={state.pending}>
            {store.order.length === 0 && state.pending.length === 0 && <Welcome state={state} />}
            <Waiting state={state} />
          </Transcript>
          <Composer state={state} onHostMessage={onHostMessage} />
        </>
      ) : (
        <PhaseView phase={state.phase} state={state} />
      )}
    </div>
  );
}

// Memoized on `state`, which live text does not change.
const Header = memo(function Header({ state }: { state: UiState }) {
  const [open, setOpen] = useState(false);
  return (
    <header className="header">
      <RepoLine state={state} />
      {state.phase.kind === 'ready' && (
        <div className="headrow">
          <button type="button" className="chattitle" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen((o) => !o)} title="Chats of this repository">
            {state.chat?.title ?? 'New chat'} ▾
          </button>
          <span className="spacer" />
          <button type="button" className="icon" aria-label="New chat" title="New chat" onClick={() => send({ type: 'newChat' })}>
            +
          </button>
          {!state.isTab && (
            <button type="button" className="icon" aria-label="Open in editor tab" title="Open in Editor Tab" onClick={() => send({ type: 'openInTab' })}>
              ⧉
            </button>
          )}
        </div>
      )}
      {open && state.phase.kind === 'ready' && <ChatList state={state} close={() => setOpen(false)} />}
    </header>
  );
});

function baseName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

/** The header always names the repository, or says why there is none yet. */
function RepoLine({ state }: { state: UiState }) {
  const p = state.phase;
  let name = 'none';
  let title = 'No repository bound yet';
  let note = '';
  if (state.repo) {
    name = state.repo.name;
    title = state.repo.path;
  } else if (p.kind === 'unknown_repo') {
    name = baseName(p.path);
    title = p.path;
    note = ' (not added to DevAgentForce)';
  } else if (p.kind === 'not_git') {
    name = baseName(p.path);
    title = p.path;
    note = ' (not a Git repository)';
  } else if (p.kind === 'pick_folder') {
    note = ' (choose a folder)';
  }
  return (
    <div className="repo" title={title}>
      Repository: <strong>{name}</strong>
      {note}
    </div>
  );
}

function ChatList({ state, close }: { state: UiState; close: () => void }) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  return (
    <div className="chatlist" role="menu" aria-label="Chats" onKeyDown={(e) => e.key === 'Escape' && close()}>
      <button
        type="button"
        role="menuitem"
        className="listitem"
        onClick={() => {
          send({ type: 'newChat' });
          close();
        }}
      >
        + New chat
      </button>
      {state.chats.length === 0 && <div className="muted listitem">No chats for this repository yet.</div>}
      {state.chats.map((c) => (
        <div key={c.id} className={`listrow ${state.chat?.id === c.id ? 'current' : ''}`}>
          {renaming === c.id ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (title.trim()) send({ type: 'renameChat', chatId: c.id, title: title.trim() });
                setRenaming(null);
              }}
            >
              <input autoFocus aria-label="Chat title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} onBlur={() => setRenaming(null)} />
            </form>
          ) : (
            <button
              type="button"
              role="menuitem"
              className="listitem grow"
              onClick={() => {
                send({ type: 'openChat', chatId: c.id });
                close();
              }}
            >
              {c.title} {c.status !== 'idle' && <span className="badge">{c.status}</span>}
            </button>
          )}
          <button
            type="button"
            className="icon"
            aria-label={`Rename ${c.title}`}
            title="Rename"
            onClick={() => {
              setRenaming(c.id);
              setTitle(c.title);
            }}
          >
            ✎
          </button>
          <button type="button" className="icon" aria-label={`Open ${c.title} in DevAgentForce`} title="Open in DevAgentForce" onClick={() => send({ type: 'openInDashboard', chatId: c.id })}>
            ↗
          </button>
        </div>
      ))}
      {!state.features.parallel_chats && state.edition !== null && (
        <button type="button" className="lockline" onClick={() => send({ type: 'proInfo', feature: 'parallel_chats' })}>
          🔒 Several chats at once (Pro)
        </button>
      )}
    </div>
  );
}

const Banners = memo(function Banners({ state }: { state: UiState }) {
  const [hiddenNotice, setHiddenNotice] = useState<string | null>(null);
  return (
    <>
      {!state.trusted && (
        <div className="banner warn" role="status">
          This workspace is not trusted. Sending messages and starting DevAgentForce are turned off.
        </div>
      )}
      {state.unauthorized && state.phase.kind === 'ready' && (
        <div className="banner warn" role="alert">
          DevAgentForce no longer accepts this editor. Your draft is kept.
          <button type="button" className="primary small" onClick={() => send({ type: 'action', action: 'reconnect' })}>
            Reconnect
          </button>
        </div>
      )}
      {state.phase.kind === 'ready' && (state.connection === 'offline' || state.connection === 'reconnecting') && (
        <div className={`banner ${state.connection === 'offline' ? 'warn' : ''}`} role="status">
          {state.connection === 'offline' ? 'Offline: DevAgentForce is not reachable. Retrying…' : 'Reconnecting…'}
        </div>
      )}
      {state.error && (
        <div className="banner error" role="alert">
          {state.error}
        </div>
      )}
      {state.notice && state.notice !== hiddenNotice && (
        <div className="banner info" role="status">
          {state.notice}
          {state.upgradeUrl && (
            <button type="button" className="linkish" onClick={() => send({ type: 'action', action: 'upgrade' })}>
              About Pro
            </button>
          )}
          <button type="button" className="icon" aria-label="Dismiss" onClick={() => setHiddenNotice(state.notice)}>
            ×
          </button>
        </div>
      )}
    </>
  );
});

function Waiting({ state }: { state: UiState }) {
  if (state.chat?.status !== 'queued') return null;
  return (
    <div className="waiting" role="status">
      <div>Waiting: {state.chat.waitingReason || 'the chat is in the queue.'}</div>
      {state.freeLimitWait && (
        <button type="button" className="lockline" onClick={() => send({ type: 'proInfo', feature: 'parallel_chats' })}>
          DevAgentForce Pro can run several chats at once.
        </button>
      )}
    </div>
  );
}

function Welcome({ state }: { state: UiState }) {
  return (
    <div className="welcome muted">
      <p>Agents work in full auto in {state.repo?.name ?? 'this repository'} and leave their changes uncommitted.</p>
      <p>Review them in the Source Control view.</p>
    </div>
  );
}

function Action({ action, children, primary }: { action: Extract<Parameters<typeof send>[0], { type: 'action' }>['action']; children: string; primary?: boolean }) {
  return (
    <button type="button" className={primary ? 'primary' : 'secondary'} onClick={() => send({ type: 'action', action })}>
      {children}
    </button>
  );
}

function PhaseView({ phase, state }: { phase: Phase; state: UiState }) {
  switch (phase.kind) {
    case 'loading':
    case 'starting':
      return (
        <div className="center" role="status" aria-live="polite">
          <div className="spinner" aria-hidden="true" />
          <p>{phase.message}</p>
        </div>
      );
    case 'unsupported':
      return (
        <div className="center">
          <p>{phase.message}</p>
        </div>
      );
    case 'update_extension':
    case 'update_server':
      return (
        <div className="center card" role="alert">
          <p>{phase.message}</p>
          <div className="row">
            <Action action={phase.kind === 'update_extension' ? 'updateExtension' : 'updateServer'} primary>
              {phase.kind === 'update_extension' ? 'Update extension' : 'Download DevAgentForce'}
            </Action>
            <Action action="refresh">Retry</Action>
          </div>
        </div>
      );
    case 'not_installed':
      return (
        <div className="center card">
          <h2>Welcome to DevAgentForce</h2>
          <p>DevAgentForce runs coding agents on this machine with your models, rotation profiles and MCP servers. This extension is its chat window in VS Code.</p>
          <p>It is not installed on this machine yet.</p>
          <Action action="install" primary>
            Install
          </Action>
          <Action action="refresh">I installed it</Action>
        </div>
      );
    case 'start_failed':
      return (
        <div className="center card" role="alert">
          <p>DevAgentForce did not start. {phase.reason}</p>
          <div className="row">
            <Action action="retryStart" primary>
              Retry
            </Action>
            <Action action="showLogs">Show logs</Action>
          </div>
        </div>
      );
    case 'offline':
      return (
        <div className="center card" role="status">
          <p>{phase.message}</p>
          <div className="row">
            {state.trusted && (
              <Action action="retryStart" primary>
                Start DevAgentForce
              </Action>
            )}
            <Action action="showLogs">Show logs</Action>
          </div>
        </div>
      );
    case 'connect':
      return (
        <div className="center card">
          <p>{phase.reconnect ? 'DevAgentForce no longer accepts this editor. Connect again to continue; your draft is kept.' : 'Connect VS Code to DevAgentForce. You approve the connection in DevAgentForce; no token to copy.'}</p>
          <Action action={phase.reconnect ? 'reconnect' : 'connect'} primary>
            {phase.reconnect ? 'Reconnect' : 'Connect'}
          </Action>
        </div>
      );
    case 'pairing':
      return (
        <div className="center card" role="status" aria-live="polite">
          <p>Approve this code in the browser page that just opened, or in the DevAgentForce app:</p>
          <div className="paircode" aria-label={`Code ${phase.code.split('').join(' ')}`}>
            {phase.code}
          </div>
          <p className="muted">Waiting for approval…</p>
          <div className="row">
            {phase.approveUrl && <Action action="openApprove">Open approval page</Action>}
            <Action action="cancelPairing">Cancel</Action>
          </div>
        </div>
      );
    case 'pair_failed':
      return (
        <div className="center card" role="alert">
          <p>{phase.reason}</p>
          <Action action="connect" primary>
            Try again
          </Action>
        </div>
      );
    case 'no_folder':
      return (
        <div className="center">
          <p>Open a folder to chat about it with DevAgentForce.</p>
        </div>
      );
    case 'pick_folder':
      return (
        <div className="center card">
          <p>Several folders are open. Which repository should this chat use?</p>
          <div className="col">
            {phase.folders.map((f) => (
              <button key={f.path} type="button" className="secondary" title={f.path} onClick={() => send({ type: 'pickFolder', path: f.path })}>
                {f.name}
              </button>
            ))}
          </div>
        </div>
      );
    case 'not_git':
      return (
        <div className="center card">
          <p>{phase.path} is not a Git repository. Agents leave their changes uncommitted for review in Source Control, so DevAgentForce needs Git.</p>
          <Action action="initRepo" primary>
            Initialize Repository
          </Action>
        </div>
      );
    case 'unknown_repo':
      return (
        <div className="center card">
          <p>
            {phase.hostedName
              ? `DevAgentForce knows "${phase.hostedName}" only as a hosted repository, not this folder.`
              : 'DevAgentForce does not know this folder yet.'}
          </p>
          <p className="muted" title={phase.path}>
            Adding it lets agents edit files and run commands in {phase.path}.
          </p>
          <Action action="addFolder" primary>
            Add this folder
          </Action>
        </div>
      );
    case 'ready':
      return null;
  }
}
