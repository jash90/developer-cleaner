import { useCallback, useEffect, useRef, useState } from 'react';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { statusAfterFailedCheck, type UpdateStatus } from '../utils/updateStatus';

// The window only hides on close and the app lives on in the menu bar, often for days, so a
// check at launch alone would almost never run. Check shortly after start, then periodically.
const FIRST_CHECK_DELAY_MS = 10_000;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Finds a newer signed release, downloads it in the background, and installs it only when
 * the user clicks restart. The install itself never starts on its own: it relaunches the app.
 */
export function useUpdater() {
  const [status, setStatus] = useState<UpdateStatus>({ kind: 'idle' });
  const pending = useRef<Update | null>(null);
  const busy = useRef(false);

  const runCheck = useCallback(async (manual: boolean) => {
    // One check or download at a time; a downloaded update needs no second look.
    if (busy.current || pending.current) return;
    busy.current = true;
    setStatus((current) => (manual || current.kind === 'idle' ? { kind: 'checking' } : current));
    try {
      const update = await check();
      if (!update) {
        setStatus((current) => (manual || current.kind === 'checking' ? { kind: 'up_to_date' } : current));
        return;
      }
      let downloaded = 0;
      let total: number | null = null;
      setStatus({ kind: 'downloading', version: update.version, downloaded, total });
      await update.download((event) => {
        if (event.event === 'Started') total = event.data.contentLength ?? null;
        if (event.event === 'Progress') downloaded += event.data.chunkLength;
        setStatus({ kind: 'downloading', version: update.version, downloaded, total });
      });
      pending.current = update;
      setStatus({ kind: 'ready', version: update.version });
    } catch (error) {
      setStatus((current) => statusAfterFailedCheck(current, error, manual));
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    // `tauri dev` has no signed bundle to compare against.
    if (import.meta.env.DEV) return;
    const first = window.setTimeout(() => void runCheck(false), FIRST_CHECK_DELAY_MS);
    const repeat = window.setInterval(() => void runCheck(false), CHECK_INTERVAL_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(repeat);
    };
  }, [runCheck]);

  const checkNow = useCallback(() => void runCheck(true), [runCheck]);

  const installAndRestart = useCallback(async () => {
    const update = pending.current;
    if (!update) return;
    setStatus({ kind: 'installing', version: update.version });
    try {
      await update.install();
      await relaunch();
    } catch (error) {
      // Forget the failed update, so "Check for updates" can start over.
      pending.current = null;
      // .deb and .rpm installs cannot replace themselves; the release page still works.
      const detail = error instanceof Error ? error.message : String(error);
      setStatus({
        kind: 'error',
        message: `Could not install ${update.version}: ${detail}. Download it from the releases page instead.`,
      });
    }
  }, []);

  return { status, checkNow, installAndRestart };
}

export type Updater = ReturnType<typeof useUpdater>;
