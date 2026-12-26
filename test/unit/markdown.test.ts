// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderMarkdown, splitBlocks } from '../../webview/markdown';

describe('renderMarkdown with hostile input', () => {
  const html = renderMarkdown(
    [
      '<img src=x onerror="alert(1)">',
      '<script>alert(2)</script>',
      '<iframe src="https://evil.example"></iframe>',
      '[js](javascript:alert(3))',
      '[cmd](command:workbench.action.terminal.new)',
      '[vscode](vscode://file/etc/passwd)',
      '[data](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
      '![tracker](https://example.invalid/t.png)',
      '<a href="https://ok.example" onclick="alert(4)">x</a>',
      '<style>body{display:none}</style>',
      '<form action="https://evil"><input></form>',
      '```html\n<script>alert(5)</script>\n```',
      '[ok](https://capitaltools.app)',
    ].join('\n\n'),
  );
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');

  it('removes scripts, frames, forms, styles and images', () => {
    for (const tag of ['script', 'iframe', 'img', 'style', 'form', 'input']) expect(doc.querySelectorAll(tag).length, tag).toBe(0);
  });

  it('removes event handler attributes', () => {
    for (const el of doc.querySelectorAll('*')) for (const a of el.getAttributeNames()) expect(a.startsWith('on'), a).toBe(false);
  });

  it('keeps only http(s), mailto and fragment links', () => {
    const hrefs = [...doc.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '');
    expect(hrefs.length).toBeGreaterThan(0);
    for (const h of hrefs) expect(h).toMatch(/^(https?:|mailto:|#)/);
    expect(hrefs).toContain('https://capitaltools.app');
  });

  it('shows code as text with a copy button', () => {
    const code = doc.querySelector('.codeblock pre code');
    expect(code?.textContent).toContain('<script>alert(5)</script>');
    expect(doc.querySelector('.codeblock button.copy')).not.toBeNull();
  });
});

describe('splitBlocks', () => {
  it('splits at blank lines but keeps fenced code whole', () => {
    const text = 'Intro\n\n```ts\na\n\nb\n```\n\nTail';
    expect(splitBlocks(text)).toEqual(['Intro', '```ts\na\n\nb\n```', 'Tail']);
  });

  it('keeps earlier blocks unchanged as the text grows', () => {
    const a = splitBlocks('One\n\nTw');
    const b = splitBlocks('One\n\nTwo\n\nThr');
    expect(b.slice(0, a.length - 1)).toEqual(a.slice(0, -1));
  });
});
