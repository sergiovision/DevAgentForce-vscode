import { promises as fs } from 'node:fs';

const LOCK_STALE_MS = 100_000;

/** Cross-window lock: a file created exclusively in the user's temp folder. */
export async function tryFileLock(lockPath: string, now = Date.now): Promise<(() => Promise<void>) | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fh = await fs.open(lockPath, 'wx');
      await fh.writeFile(JSON.stringify({ pid: process.pid, at: now() }));
      await fh.close();
      return async () => {
        await fs.rm(lockPath, { force: true });
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return async () => undefined;
      try {
        const st = await fs.stat(lockPath);
        if (now() - st.mtimeMs < LOCK_STALE_MS) return null;
        await fs.rm(lockPath, { force: true });
      } catch {
        /* raced with the owner releasing it */
      }
    }
  }
  return null;
}
