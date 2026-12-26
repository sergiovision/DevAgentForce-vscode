import type * as vscode from 'vscode';

const KEY = 'devagentforce.editorToken';

interface Stored {
  origin: string;
  token: string;
}

/**
 * The editor token lives only in VS Code's SecretStorage, tied to the
 * origin it was issued by. It is never written to settings, logs or the panel.
 */
export class TokenStore {
  private cache: Stored | null | undefined;

  constructor(private readonly secrets: vscode.SecretStorage) {
    secrets.onDidChange((e) => {
      if (e.key === KEY) this.cache = undefined; // another window connected or disconnected
    });
  }

  private async load(): Promise<Stored | null> {
    if (this.cache !== undefined) return this.cache;
    const raw = await this.secrets.get(KEY);
    let parsed: Stored | null = null;
    if (raw) {
      try {
        const v = JSON.parse(raw) as Partial<Stored>;
        if (typeof v.origin === 'string' && typeof v.token === 'string') parsed = { origin: v.origin, token: v.token };
      } catch {
        parsed = null;
      }
    }
    this.cache = parsed;
    return parsed;
  }

  /** The token for exactly this origin, or undefined. */
  async get(origin: string): Promise<string | undefined> {
    const s = await this.load();
    return s && s.origin === origin ? s.token : undefined;
  }

  async set(origin: string, token: string): Promise<void> {
    this.cache = { origin, token };
    await this.secrets.store(KEY, JSON.stringify(this.cache));
  }

  async clear(): Promise<void> {
    this.cache = null;
    await this.secrets.delete(KEY);
  }
}
