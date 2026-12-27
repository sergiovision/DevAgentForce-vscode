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
  /** Counts changes, so a read that one overtook is not cached. */
  private version = 0;

  /** `onChange` runs when this or another window connected or disconnected. */
  constructor(private readonly secrets: vscode.SecretStorage, onChange: () => void = () => undefined) {
    secrets.onDidChange((e) => {
      if (e.key !== KEY) return;
      this.version++;
      this.cache = undefined;
      onChange();
    });
  }

  private async load(): Promise<Stored | null> {
    if (this.cache !== undefined) return this.cache;
    const version = this.version;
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
    if (version === this.version) this.cache = parsed;
    return parsed;
  }

  /** The token for exactly this origin, or undefined. */
  async get(origin: string): Promise<string | undefined> {
    const s = await this.load();
    return s && s.origin === origin ? s.token : undefined;
  }

  async set(origin: string, token: string): Promise<void> {
    this.version++;
    this.cache = { origin, token };
    await this.secrets.store(KEY, JSON.stringify({ origin, token }));
  }

  async clear(): Promise<void> {
    this.version++;
    this.cache = null;
    await this.secrets.delete(KEY);
  }
}
