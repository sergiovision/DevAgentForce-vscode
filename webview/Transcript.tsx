import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { isUnfinished, type PendingMessage, type ViewItem } from '../src/shared/protocol';
import { renderMarkdown, splitBlocks } from './markdown';
import { send } from './vscode';

const WINDOW = 150;

function str(v: unknown): string {
  return typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function field(item: ViewItem, live: Record<string, string> | undefined, name: string): string {
  return live?.[name] ?? str(item.data[name]);
}

/** Copy buttons and links inside rendered Markdown, handled by delegation. */
function onMarkdownClick(e: MouseEvent<HTMLDivElement>): void {
  const target = e.target as HTMLElement;
  const copy = target.closest('.codeblock button.copy');
  if (copy) {
    e.preventDefault();
    const code = copy.closest('.codeblock')?.querySelector('pre')?.textContent ?? '';
    send({ type: 'copy', text: code });
    copy.textContent = 'Copied';
    setTimeout(() => (copy.textContent = 'Copy'), 1500);
    return;
  }
  const a = target.closest('a');
  if (a) {
    e.preventDefault();
    const href = a.getAttribute('href') ?? '';
    if (/^https?:\/\//i.test(href)) send({ type: 'openLink', url: href });
  }
}

const MarkdownBlock = memo(function MarkdownBlock({ text }: { text: string }) {
  return <div className="mdblock" dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />;
});

/**
 * While an item streams, finished blocks are rendered once (memoized on their
 * text) and only the last, growing block is parsed again on each update.
 * A finished item is rendered whole, so lists and links that span blocks
 * come out exactly as Markdown defines them.
 */
function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  if (!streaming) return <div className="md" onClick={onMarkdownClick} dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />;
  return (
    <div className="md" onClick={onMarkdownClick}>
      {splitBlocks(text).map((b, i) => (
        <MarkdownBlock key={i} text={b} />
      ))}
    </div>
  );
}

function formatDuration(ms: number | undefined): string | null {
  if (ms === undefined) return null;
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

function tokensLabel(v: unknown): string | null {
  if (typeof v === 'number') return `${v.toLocaleString()} tokens`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const total = num(o.total) ?? (num(o.input) ?? 0) + (num(o.output) ?? 0);
    return total ? `${total.toLocaleString()} tokens` : null;
  }
  return null;
}

const ItemView = memo(function ItemView({ item, live }: { item: ViewItem; live: Record<string, string> | undefined }) {
  const d = item.data;
  const working = isUnfinished(item);
  switch (item.type) {
    case 'user_message': {
      const delivery = str(d.delivery);
      const attachments = Array.isArray(d.attachments) ? d.attachments : [];
      return (
        <div className="item user" role="article" aria-label="Your message">
          <div className="usertext">{str(d.text)}</div>
          {attachments.length > 0 && (
            <div className="meta">
              {attachments.map((a, i) => (
                <span key={i} className="chip static">
                  {typeof a === 'string' ? a : str((a as Record<string, unknown>)?.name) || 'attachment'}
                </span>
              ))}
            </div>
          )}
          {delivery === 'live' && <div className="meta">Delivered live to the running turn</div>}
          {delivery === 'queued' && <div className="meta">Runs after the current turn</div>}
        </div>
      );
    }
    case 'assistant_message':
      return (
        <div className="item assistant" role="article" aria-label="Agent message" aria-busy={working}>
          <Markdown text={field(item, live, 'text')} streaming={working} />
          {working && <span className="cursor" aria-hidden="true" />}
        </div>
      );
    case 'reasoning':
      return (
        <details className="item fold reasoning">
          <summary>{working ? 'Thinking…' : 'Reasoning'}</summary>
          <div className="foldbody">
            <Markdown text={field(item, live, 'text')} streaming={working} />
          </div>
        </details>
      );
    case 'command': {
      const exit = num(d.exit_code);
      const output = field(item, live, 'output');
      return (
        <details className="item fold command">
          <summary>
            <span className="codicon">$</span> <code>{str(d.command)}</code>
            {working ? <span className="badge">running</span> : exit !== undefined && <span className={exit === 0 ? 'badge ok' : 'badge bad'}>exit {exit}</span>}
          </summary>
          {output && <pre className="foldbody output">{output}</pre>}
        </details>
      );
    }
    case 'tool_call': {
      const server = str(d.server);
      return (
        <details className="item fold tool">
          <summary>
            Tool <code>{server ? `${server} · ` : ''}{str(d.name)}</code>
          </summary>
          <div className="foldbody">{field(item, live, 'summary')}</div>
        </details>
      );
    }
    case 'file_change': {
      const path = str(d.path);
      const change = str(d.change) || 'modified';
      return (
        <div className="item file">
          <button type="button" className="linkish" onClick={() => send({ type: 'openFile', path })} title={`Show the change to ${path}`}>
            <span className={`change ${change}`}>{change}</span> {path}
          </button>
        </div>
      );
    }
    case 'error':
      return (
        <div className="item error" role="alert">
          {field(item, live, 'text') || 'Error'}
          {str(d.code) && <span className="meta"> ({str(d.code)})</span>}
        </div>
      );
    case 'turn_end': {
      const parts = [
        str(d.result) || 'completed',
        formatDuration(num(d.duration_ms)),
        tokensLabel(d.tokens),
        num(d.cost_usd) !== undefined ? `$${num(d.cost_usd)!.toFixed(4)}` : null,
        [str(d.vendor), str(d.model)].filter(Boolean).join(' / ') || null,
      ].filter(Boolean);
      return (
        <div className={`item turnend ${str(d.result)}`} role="note">
          {parts.join(' · ')}
        </div>
      );
    }
    case 'notice':
      return <div className="item notice">{field(item, live, 'text')}</div>;
    default:
      return <div className="item notice">{field(item, live, 'text') || `(${item.type})`}</div>;
  }
});

export function Transcript(props: {
  order: string[];
  items: Map<string, ViewItem>;
  live: Map<string, Record<string, string>>;
  pending: PendingMessage[];
  children?: React.ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [shown, setShown] = useState(WINDOW);
  const [away, setAway] = useState(false);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    stick.current = atBottom;
    setAway(!atBottom);
  }, []);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  useEffect(() => {
    // A new chat starts at the bottom with the window reset.
    stick.current = true;
    setShown(WINDOW);
  }, [props.order[0]]);

  const start = Math.max(0, props.order.length - shown);
  const visible = props.order.slice(start);

  // Screen readers hear a short status, not every streamed change to the log.
  const working = props.order.some((id) => {
    const it = props.items.get(id);
    return it !== undefined && isUnfinished(it);
  });
  const wasWorking = useRef(false);
  const [announce, setAnnounce] = useState('');
  useEffect(() => {
    if (working && !wasWorking.current) setAnnounce('The agent is working…');
    else if (!working && wasWorking.current) setAnnounce('The agent finished.');
    wasWorking.current = working;
  }, [working]);

  return (
    <div className="transcript" ref={scroller} onScroll={onScroll} role="log" aria-live="off" aria-label="Chat transcript">
      <div className="sr-only" role="status" aria-live="polite">
        {announce}
      </div>
      {start > 0 && (
        <button type="button" className="secondary earlier" onClick={() => setShown((n) => n + WINDOW)}>
          Show {Math.min(start, WINDOW)} earlier
        </button>
      )}
      {visible.map((id) => {
        const it = props.items.get(id);
        return it ? <ItemView key={id} item={it} live={props.live.get(id)} /> : null;
      })}
      {props.pending.map((p) => (
        <div key={p.localId} className="item user pending" aria-label="Your message, sending">
          <div className="usertext">{p.text}</div>
          <div className="meta">
            {p.state === 'sending' && 'Sending…'}
            {p.state === 'live' && 'Delivered live to the running turn'}
            {p.state === 'queued' && 'Runs after the current turn'}
            {p.state === 'started' && 'Started'}
          </div>
        </div>
      ))}
      {props.children}
      {away && (
        <button
          type="button"
          className="jump"
          aria-label="Scroll to the latest message"
          onClick={() => {
            stick.current = true;
            const el = scroller.current;
            if (el) el.scrollTop = el.scrollHeight;
            setAway(false);
          }}
        >
          ↓ Latest
        </button>
      )}
    </div>
  );
}
