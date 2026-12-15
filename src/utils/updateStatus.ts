/** Where the self-updater is, as the Settings panel and the update banner show it. */
export type UpdateStatus =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up_to_date' }
  | { kind: 'downloading'; version: string; downloaded: number; total: number | null }
  | { kind: 'ready'; version: string }
  | { kind: 'installing'; version: string }
  | { kind: 'error'; message: string };

export const RELEASES_URL = 'https://github.com/jash90/developer-cleaner/releases/latest';

/** One line for the Settings panel; `null` when there is nothing worth saying. */
export function describeUpdateStatus(status: UpdateStatus): string | null {
  switch (status.kind) {
    case 'idle':
      return null;
    case 'checking':
      return 'Checking for updates…';
    case 'up_to_date':
      return 'You have the latest version.';
    case 'downloading': {
      if (!status.total) return `Downloading ${status.version}…`;
      const percent = Math.min(100, Math.floor((status.downloaded / status.total) * 100));
      return `Downloading ${status.version}… ${percent}%`;
    }
    case 'ready':
      return `Version ${status.version} is downloaded. Restart to install it.`;
    case 'installing':
      return `Installing ${status.version}…`;
    case 'error':
      return status.message;
  }
}

/**
 * Restarting ends whatever the app is doing, so the restart waits for scans and removals.
 * A removal cut short mid-tree leaves half-deleted folders behind.
 */
export function canRestartForUpdate(status: UpdateStatus, busy: boolean): boolean {
  return status.kind === 'ready' && !busy;
}

/**
 * Checks that run on their own stay silent when they fail: before the first signed release
 * exists the feed is a 404, and offline is normal for a laptop. Only a check the user asked
 * for reports its error.
 */
export function statusAfterFailedCheck(previous: UpdateStatus, error: unknown, manual: boolean): UpdateStatus {
  // A download cut off in the background must not leave Settings frozen at a percentage.
  if (!manual) return previous.kind === 'checking' || previous.kind === 'downloading' ? { kind: 'idle' } : previous;
  const detail = error instanceof Error ? error.message : String(error);
  return { kind: 'error', message: `Could not check for updates: ${detail}` };
}
