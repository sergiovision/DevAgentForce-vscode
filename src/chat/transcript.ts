import type { DeltaEvent, TranscriptItem } from '../api/types';
import { isUnfinished, type ViewItem } from '../shared/protocol';

export { isUnfinished };

/**
 * Stored transcript items keyed by id, in first-seen order, plus live text
 * for unfinished items. An item re-sent with a new `seq` replaces the old
 * copy in place.
 */
export class Transcript {
  private readonly items = new Map<string, TranscriptItem>();
  private readonly live = new Map<string, Map<string, string>>();
  lastSeq = 0;

  get size(): number {
    return this.items.size;
  }

  upsert(item: TranscriptItem): ViewItem {
    this.items.set(item.id, item);
    if (item.seq > this.lastSeq) this.lastSeq = item.seq;
    if (!isUnfinished(item)) this.live.delete(item.id);
    // Live text for an item that never arrived cannot be shown. Drop it when
    // the turn ends, so it does not pile up until the next reconnect.
    if (item.type === 'turn_end') for (const id of this.live.keys()) if (!this.items.has(id)) this.live.delete(id);
    return toView(item);
  }

  /** Appends live text. Returns false when the item is already finished. */
  delta(d: DeltaEvent): boolean {
    const item = this.items.get(d.item_id);
    if (item && !isUnfinished(item)) return false;
    let fields = this.live.get(d.item_id);
    if (!fields) {
      fields = new Map();
      this.live.set(d.item_id, fields);
    }
    fields.set(d.field, (fields.get(d.field) ?? '') + d.text);
    return true;
  }

  /** On a new connection the server resends the current text of unfinished items. */
  resetLive(): void {
    this.live.clear();
  }

  liveText(itemId: string, field: string): string | undefined {
    return this.live.get(itemId)?.get(field);
  }

  liveEntries(): { itemId: string; field: string; text: string }[] {
    const out: { itemId: string; field: string; text: string }[] = [];
    for (const [itemId, fields] of this.live) for (const [field, text] of fields) out.push({ itemId, field, text });
    return out;
  }

  get(id: string): TranscriptItem | undefined {
    return this.items.get(id);
  }

  list(): ViewItem[] {
    return [...this.items.values()].map(toView);
  }

  clear(): void {
    this.items.clear();
    this.live.clear();
    this.lastSeq = 0;
  }
}

function toView(item: TranscriptItem): ViewItem {
  return { id: item.id, type: item.type, status: item.status, data: item.data };
}
