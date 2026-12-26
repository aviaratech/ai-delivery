import * as lockfile from 'proper-lockfile';

import { logDebug } from '../logger.js';

/** Run one operation while holding the file's lock; refuse when another process holds it. */
export async function withLock<T>(lockPath: string, { operation }: { operation: () => Promise<T> }): Promise<T> {
  const release = await lockfile
    .lock(lockPath, { realpath: false, retries: 0, stale: 10_000 })
    .catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'ELOCKED') throw error;
      throw new Error(`Another process holds the plugin lock ${lockPath}. Retry when it finishes.`);
    });
  logDebug(`Lock acquired on ${lockPath}`);
  try {
    return await operation();
  } finally {
    await release();
    logDebug(`Lock released on ${lockPath}`);
  }
}
