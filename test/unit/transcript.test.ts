import { describe, expect, it } from 'vitest';
import { Transcript } from '../../src/chat/transcript';

describe('Transcript', () => {
  it('replaces an item re-sent with a new seq in place', () => {
    const t = new Transcript();
    t.upsert({ seq: 1, id: 'a', type: 'user_message', status: 'completed', data: { text: 'hi' } });
    t.upsert({ seq: 2, id: 'b', type: 'assistant_message', status: 'in_progress', data: {} });
    t.upsert({ seq: 3, id: 'c', type: 'command', status: 'completed', data: {} });
    t.upsert({ seq: 4, id: 'b', type: 'assistant_message', status: 'completed', data: { text: 'done' } });
    expect(t.list().map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(t.get('b')?.data.text).toBe('done');
    expect(t.lastSeq).toBe(4);
  });

  it('keeps live text for unfinished items and drops it when they finish', () => {
    const t = new Transcript();
    t.upsert({ seq: 1, id: 'b', type: 'assistant_message', status: 'in_progress', data: {} });
    t.delta({ item_id: 'b', field: 'text', text: 'Hel' });
    t.delta({ item_id: 'b', field: 'text', text: 'lo' });
    expect(t.liveText('b', 'text')).toBe('Hello');
    t.resetLive();
    expect(t.liveText('b', 'text')).toBeUndefined();
    t.delta({ item_id: 'b', field: 'text', text: 'Hello' });
    t.upsert({ seq: 2, id: 'b', type: 'assistant_message', status: 'completed', data: { text: 'Hello' } });
    expect(t.liveText('b', 'text')).toBeUndefined();
    expect(t.delta({ item_id: 'b', field: 'text', text: 'late' })).toBe(false);
  });

  it('drops live text for an item that never arrived when the turn ends', () => {
    const t = new Transcript();
    t.delta({ item_id: 'ghost', field: 'text', text: 'lost' });
    expect(t.liveText('ghost', 'text')).toBe('lost');
    t.upsert({ seq: 1, id: 'end', type: 'turn_end', status: 'completed', data: {} });
    expect(t.liveText('ghost', 'text')).toBeUndefined();
  });
});
