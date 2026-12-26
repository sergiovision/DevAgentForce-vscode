import { isUnfinished, type HostToWebview, type UiState, type ViewItem } from '../src/shared/protocol';

export interface Store {
  state: UiState | null;
  order: string[];
  items: Map<string, ViewItem>;
  live: Map<string, Record<string, string>>;
}

export function emptyStore(): Store {
  return { state: null, order: [], items: new Map(), live: new Map() };
}

/** Applies one host message. Returns a new store object when something visible changed. */
export function reduce(store: Store, msg: HostToWebview): Store {
  switch (msg.type) {
    case 'state':
      return { ...store, state: msg.state };
    case 'transcriptReset': {
      const items = new Map<string, ViewItem>();
      const order: string[] = [];
      for (const it of msg.items) {
        if (!items.has(it.id)) order.push(it.id);
        items.set(it.id, it);
      }
      return { ...store, items, order, live: new Map() };
    }
    case 'items': {
      const items = new Map(store.items);
      let order = store.order;
      const live = new Map(store.live);
      for (const it of msg.items) {
        if (!items.has(it.id)) order = [...order, it.id];
        items.set(it.id, it);
        if (!isUnfinished(it)) live.delete(it.id);
        // Live text for an item that never arrived is dropped when the turn ends.
        if (it.type === 'turn_end') for (const id of live.keys()) if (!items.has(id)) live.delete(id);
      }
      return { ...store, items, order, live };
    }
    case 'delta': {
      const live = new Map(store.live);
      const prev = live.get(msg.itemId) ?? {};
      live.set(msg.itemId, { ...prev, [msg.field]: (prev[msg.field] ?? '') + msg.text });
      return { ...store, live };
    }
    case 'liveReset':
      return { ...store, live: new Map() };
    default:
      return store;
  }
}
