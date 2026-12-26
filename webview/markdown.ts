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
