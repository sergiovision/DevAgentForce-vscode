import { describe, expect, it } from 'vitest';
import { parseWebviewMessage } from '../../src/shared/protocol';

describe('parseWebviewMessage', () => {
  it.each([
    null,
    'ready',
    [],
    { type: 'nope' },
    { type: 'send', requestId: -1, text: 'x' },
    { type: 'send', requestId: 1, text: 5 },
    { type: 'openChat', chatId: '../../x' },
    { type: 'action', action: 'runCommand' },
    { type: 'addFile', path: 'a\0b' },
    { type: 'addImage', name: 'x.svg', mime: 'image/svg+xml', dataBase64: 'AAAA' },
    { type: 'addImage', name: 'x.png', mime: 'image/png', dataBase64: '<script>' },
    { type: 'proInfo', feature: 'everything' },
    { type: 'renameChat', chatId: '1', title: '   ' },
  ])('rejects %j', (m) => {
    expect(parseWebviewMessage(m)).toBeNull();
  });

  it('drops unknown fields', () => {
    expect(parseWebviewMessage({ type: 'send', requestId: 1, text: 'hi', token: 'x', url: 'http://evil' })).toEqual({ type: 'send', requestId: 1, text: 'hi' });
  });

  it('rejects an oversized image', () => {
    expect(parseWebviewMessage({ type: 'addImage', name: 'a.png', mime: 'image/png', dataBase64: 'A'.repeat(14_000_000) })).toBeNull();
  });
});
