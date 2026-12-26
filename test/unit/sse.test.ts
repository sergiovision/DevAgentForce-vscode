import { describe, expect, it } from 'vitest';
import { SseParser } from '../../src/api/sse';

describe('SseParser', () => {
  it('parses events split across arbitrary chunks', () => {
    const text = 'id: 1\nevent: item\ndata: {"a":1}\n\n: ping\n\nevent: delta\ndata: {"b":2}\n\n';
    for (let size = 1; size <= text.length; size++) {
      const p = new SseParser();
      const out = [];
      for (let i = 0; i < text.length; i += size) out.push(...p.feed(text.slice(i, i + size)));
      expect(out).toEqual([
        { event: 'item', data: '{"a":1}', id: '1' },
        { event: 'delta', data: '{"b":2}', id: '1' },
      ]);
    }
  });

  it('handles CRLF, CR, multi-line data and default event name', () => {
    const p = new SseParser();
    expect(p.feed('data: a\r\ndata: b\r\n\r\ndata:c\r\r\n')).toEqual([
      { event: 'message', data: 'a\nb' },
      { event: 'message', data: 'c' },
    ]);
  });

  it('waits when a chunk ends in a lone CR', () => {
    const p = new SseParser();
    expect(p.feed('data: x\r')).toEqual([]);
    expect(p.feed('\n\r\n')).toEqual([{ event: 'message', data: 'x' }]);
  });

  it('ignores comments, unknown fields and events without data', () => {
    const p = new SseParser();
    expect(p.feed(': ping\n\nfoo: bar\nevent: state\n\nretry: 3000\n\n')).toEqual([]);
    expect(p.retry).toBe(3000);
  });

  it('discards an unterminated event at the end', () => {
    const p = new SseParser();
    expect(p.feed('event: item\ndata: {"x":1}\n')).toEqual([]);
    p.end();
    expect(p.feed('\n')).toEqual([]);
  });
});
