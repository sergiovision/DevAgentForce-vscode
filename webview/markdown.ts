import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';

/**
 * Agent output is untrusted. Raw HTML is off in markdown-it, and the result
 * still goes through DOMPurify with a short allow-list. Links are not
 * followed by the webview: clicks are routed to the host, which opens only
 * http(s) URLs.
 */
const md = new MarkdownIt({ html: false, linkify: true, breaks: false, typographer: false });

md.validateLink = (url: string) => /^(https?:|mailto:|#)/i.test(url.trim());

md.renderer.rules.fence = (tokens, idx) => {
  const token = tokens[idx]!;
  const lang = token.info.trim().split(/\s+/)[0] ?? '';
  const code = md.utils.escapeHtml(token.content);
  const label = lang ? md.utils.escapeHtml(lang) : 'code';
  return `<div class="codeblock"><div class="codebar"><span class="lang">${label}</span><button type="button" class="copy" aria-label="Copy code">Copy</button></div><pre><code>${code}</code></pre></div>`;
};
md.renderer.rules.code_block = md.renderer.rules.fence;

md.renderer.rules.image = (tokens, idx) => {
  // No remote images: show the alt text as a link instead.
  const t = tokens[idx]!;
  const src = t.attrGet('src') ?? '';
  const alt = md.utils.escapeHtml(t.content || 'image');
  return /^https?:/i.test(src) ? `<a href="${md.utils.escapeHtml(src)}">${alt}</a>` : alt;
};

const ALLOWED_TAGS = [
  'a', 'b', 'blockquote', 'br', 'button', 'code', 'del', 'div', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'hr', 'i', 'li', 'ol', 'p', 'pre', 's', 'span', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul',
];
const ALLOWED_ATTR = ['href', 'title', 'class', 'aria-label', 'start', 'align'];

export function renderMarkdown(text: string): string {
  const html = md.render(text);
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#)/i,
  });
}

/**
 * Splits Markdown at blank lines outside fenced code. Text that only grows
 * keeps every block but the last unchanged, so a streaming message can
 * render finished blocks once and re-parse only the tail.
 */
export function splitBlocks(text: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: { ch: string; len: number } | undefined;
  for (const line of text.split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (m && m[1]![0] === fence.ch && m[1]!.length >= fence.len && !m[2]!.trim()) fence = undefined;
    } else if (m && !(m[1]![0] === '`' && m[2]!.includes('`'))) {
      fence = { ch: m[1]![0]!, len: m[1]!.length };
    } else if (!line.trim()) {
      if (current.length) blocks.push(current.join('\n'));
      current = [];
      continue;
    }
    current.push(line);
  }
  blocks.push(current.join('\n'));
  return blocks;
}
