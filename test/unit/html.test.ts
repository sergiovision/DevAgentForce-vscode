import { describe, expect, it } from 'vitest';
import { panelHtml } from '../../src/chat/html';

describe('panel HTML', () => {
  const html = panelHtml({ cspSource: 'vscode-webview://abc', scriptUri: 'vscode-webview://abc/main.js', styleUri: 'vscode-webview://abc/main.css', nonce: 'N0nce', title: 'DevAgentForce' });
  const csp = /content="([^"]+)"/.exec(html)![1]!.replace(/&#39;/g, "'");

  it('has a strict CSP with a nonce and no remote or inline code', () => {
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'nonce-N0nce'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toMatch(/https?:/);
  });

  it('loads only the nonce-tagged bundle', () => {
    expect(html).toContain('<script nonce="N0nce" src="vscode-webview://abc/main.js"></script>');
    expect((html.match(/<script/g) ?? []).length).toBe(1);
  });
});
