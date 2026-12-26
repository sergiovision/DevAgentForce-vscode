import { memo, useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import type { HostToWebview, UiState } from '../src/shared/protocol';
import { loadState, saveState, send } from './vscode';

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMAGE = 10 * 1024 * 1024;
const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);

let nextRequest = 1;

function readImage(file: File): void {
  if (!IMAGE_TYPES.includes(file.type) || file.size > MAX_IMAGE) return;
  const reader = new FileReader();
  reader.onload = () => {
    const url = String(reader.result ?? '');
    const comma = url.indexOf(',');
    if (comma > 0) send({ type: 'addImage', name: file.name || 'pasted-image', mime: file.type, dataBase64: url.slice(comma + 1) });
  };
  reader.readAsDataURL(file);
}

/** `file:///C:/x` → `C:\x`, `file:///home/x` → `/home/x`. The host checks the path. */
function uriToPath(uri: string): string | null {
  try {
    const u = new URL(uri);
    if (u.protocol !== 'file:') return null;
    const p = decodeURIComponent(u.pathname);
    return /^\/[A-Za-z]:/.test(p) ? p.slice(1).replace(/\//g, '\\') : p;
  } catch {
    return null;
  }
}

// Memoized: live text changes the store many times a second, but not `state`.
export const Composer = memo(function Composer({ state, onHostMessage }: { state: UiState; onHostMessage: (fn: (m: HostToWebview) => void) => () => void }) {
  const [text, setText] = useState(() => loadState().draft ?? '');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [results, setResults] = useState<string[]>([]);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const lastLocalEdit = useRef(0);
  const inflight = useRef<{ id: number; text: string } | null>(null);
  const searchId = useRef(0);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const busy = !!state.chat && state.chat.status !== 'idle';
  const canSend = state.phase.kind === 'ready' && state.trusted && !state.unauthorized;

  useEffect(
    () =>
      onHostMessage((m) => {
        if (m.type === 'draft') {
          if (Date.now() - lastLocalEdit.current > 1000) setText(m.text);
        } else if (m.type === 'sendResult' && inflight.current?.id === m.requestId) {
          const sent = inflight.current.text;
          inflight.current = null;
          setSending(false);
          if (m.ok) {
            setSendError(null);
            setText((cur) => (cur === sent ? '' : cur));
            saveState({ draft: '' });
          } else {
            setSendError(m.error ?? 'Not sent.');
          }
        } else if (m.type === 'fileResults' && m.requestId === searchId.current) {
          setResults(m.files);
          setActive(0);
        } else if (m.type === 'focusInput') {
          input.current?.focus();
        }
      }),
    [onHostMessage],
  );

  const update = useCallback((value: string) => {
    setText(value);
    lastLocalEdit.current = Date.now();
    saveState({ draft: value });
    if (draftTimer.current) clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => send({ type: 'draft', text: value }), 300);
  }, []);

  const detectMention = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const m = /(^|\s)@([^\s@]{0,100})$/.exec(before);
    if (m) {
      const start = caret - m[2]!.length - 1;
      setMention({ start, query: m[2]! });
      const id = ++nextRequest;
      searchId.current = id;
      send({ type: 'searchFiles', requestId: id, query: m[2]! });
    } else {
      setMention(null);
      setResults([]);
    }
  };

  const pickFile = (path: string) => {
    if (!mention) return;
    const caret = input.current?.selectionStart ?? text.length;
    const value = text.slice(0, mention.start) + text.slice(caret);
    update(value);
    setMention(null);
    setResults([]);
    send({ type: 'addFile', path });
    input.current?.focus();
  };

  const doSend = () => {
    if (!canSend || sending) return;
    if (!text.trim() && !state.chips.some((c) => c.kind === 'image')) return;
    const id = ++nextRequest;
    inflight.current = { id, text };
    setSending(true);
    setSendError(null);
    if (draftTimer.current) clearTimeout(draftTimer.current);
    send({ type: 'send', requestId: id, text });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mention && results.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActive((a) => (a + 1) % results.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActive((a) => (a - 1 + results.length) % results.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pickFile(results[active]!);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMention(null);
        setResults([]);
        return;
      }
    }
    if (e.key === 'Escape' && busy) {
      e.preventDefault();
      send({ type: 'stop' });
      return;
    }
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    const modifier = isMac ? e.metaKey : e.ctrlKey;
    if (state.sendWithModifierEnter) {
      if (modifier) {
        e.preventDefault();
        doSend();
      }
      return;
    }
    if (!e.shiftKey && !e.altKey) {
      e.preventDefault();
      doSend();
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...e.clipboardData.files].filter((f) => IMAGE_TYPES.includes(f.type));
    if (files.length) {
      e.preventDefault();
      files.forEach(readImage);
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    const files = [...e.dataTransfer.files];
    const uris = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('application/vnd.code.uri-list') || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('#'));
    if (!files.length && !uris.length) return;
    e.preventDefault();
    files.filter((f) => IMAGE_TYPES.includes(f.type)).forEach(readImage);
    for (const u of uris) {
      const p = uriToPath(u);
      if (p) send({ type: 'addFile', path: p });
    }
  };

  const sendHint = state.sendWithModifierEnter ? `${isMac ? 'Cmd' : 'Ctrl'}+Enter to send` : 'Enter to send, Shift+Enter for a new line';
  const placeholder = !state.trusted
    ? 'Trust this workspace to send messages'
    : busy
      ? state.features.live_steering
        ? 'Send a message to steer the running turn…'
        : 'Send a message to run after this turn…'
      : 'Ask the agent. Type @ to add a file.';

  return (
    <div className="composer" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      {state.chips.length > 0 && (
        <ul className="chips" aria-label="Attached context">
          {state.chips.map((c) => (
            <li key={c.id} className={`chip ${c.auto ? 'auto' : ''}`} title={c.title}>
              <span className="chipkind" aria-hidden="true">
                {c.kind === 'image' ? '🖼' : c.kind === 'selection' ? '⌶' : '📄'}
              </span>
              <span>{c.label}</span>
              <button type="button" className="chipx" aria-label={`Remove ${c.title}`} onClick={() => send({ type: 'removeChip', id: c.id })}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {mention && results.length > 0 && (
        <ul className="mentions" role="listbox" aria-label="Files">
          {results.map((f, i) => (
            <li
              key={f}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                pickFile(f);
              }}
            >
              {f}
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={input}
        value={text}
        rows={3}
        aria-label={`Message. ${sendHint}. Escape stops the turn.`}
        placeholder={placeholder}
        disabled={!state.trusted}
        onChange={(e) => {
          update(e.target.value);
          detectMention(e.target.value, e.target.selectionStart);
        }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
      {sendError && (
        <div className="senderror" role="alert">
          {sendError}
        </div>
      )}
      <div className="composerbar">
        <ModelPicker state={state} />
        <span className="hint">{sendHint}</span>
        {busy && (
          <button type="button" className="stop" onClick={() => send({ type: 'stop' })} aria-label="Stop the turn (Escape)">
            ■ Stop
          </button>
        )}
        <button type="button" className="primary" onClick={doSend} disabled={!canSend || sending || (!text.trim() && !state.chips.some((c) => c.kind === 'image'))}>
          {sending ? 'Sending…' : 'Send'}
        </button>
      </div>
      {busy && !state.features.live_steering && (
        <button type="button" className="lockline" onClick={() => send({ type: 'proInfo', feature: 'live_steering' })}>
          🔒 Messages sent now run after this turn. Live delivery is in Pro.
        </button>
      )}
    </div>
  );
});

function ModelPicker({ state }: { state: UiState }) {
  if (!state.options.length) return null;
  const profiles = state.options.filter((o) => o.group === 'profile');
  const models = state.options.filter((o) => o.group === 'model');
  const label = (o: (typeof state.options)[number]) => `${o.locked ? '🔒 ' : ''}${o.label}${o.locked ? ' (Pro)' : ''}${o.disabled && o.reason ? ` — ${o.reason}` : ''}`;
  return (
    <select
      className="picker"
      aria-label="Model or rotation profile for the next turn"
      value={state.selectedKey ?? ''}
      onChange={(e) => send({ type: 'selectModel', key: e.target.value })}
    >
      {state.selectedKey === null && <option value="">Default</option>}
      {profiles.length > 0 && (
        <optgroup label="Rotation profiles">
          {profiles.map((o) => (
            <option key={o.key} value={o.key} disabled={o.disabled}>
              {label(o)}
            </option>
          ))}
        </optgroup>
      )}
      {models.length > 0 && (
        <optgroup label="Models">
          {models.map((o) => (
            <option key={o.key} value={o.key} disabled={o.disabled}>
              {label(o)}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}
