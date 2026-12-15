import { useState } from 'react';
import { CloseIcon } from '../ui';
import { canRestartForUpdate, type UpdateStatus } from '../../utils/updateStatus';

interface UpdateBannerProps {
  status: UpdateStatus;
  /** A scan or removal is running; restarting now would cut it short. */
  busy: boolean;
  onRestart: () => void;
}

/** Shown once a newer version is downloaded. Restarting is always the user's click. */
export function UpdateBanner({ status, busy, onRestart }: UpdateBannerProps) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (status.kind !== 'ready' && status.kind !== 'installing') return null;
  if (dismissed === status.version) return null;

  const installing = status.kind === 'installing';
  return (
    <div role="status" className="flex-none flex items-center justify-between gap-4 border-b border-blue-200 bg-blue-50 px-6 py-2 text-[12.5px] text-blue-900">
      <span>
        {installing
          ? `Installing Developer Cleaner ${status.version}…`
          : `Developer Cleaner ${status.version} is ready.`}
        {!installing && busy && ' Restart becomes available when the current scan or removal finishes.'}
      </span>
      {!installing && (
        <span className="flex items-center gap-3">
          <button
            type="button"
            onClick={onRestart}
            disabled={!canRestartForUpdate(status, busy)}
            className="rounded-md bg-blue-600 px-3 py-1 font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Restart to update
          </button>
          <button type="button" aria-label="Dismiss update notice" onClick={() => setDismissed(status.version)} className="text-blue-500 hover:text-blue-800">
            <CloseIcon />
          </button>
        </span>
      )}
    </div>
  );
}
