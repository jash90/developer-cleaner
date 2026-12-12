import { CloseIcon } from '../ui';

interface BannersProps {
  repositoryWarnings: string[];
  onDismissWarnings: () => void;
  report: string[] | null;
  errors: string[];
  onDismissReport: () => void;
  onDismissErrors: () => void;
}

/** What the last cleanup did, and every error from any category: one failure never hides another. */
export function Banners({
  report, errors, repositoryWarnings, onDismissReport, onDismissErrors, onDismissWarnings,
}: BannersProps) {
  return (
    <>
      {report && report.length > 0 && (
        <div className="flex-none bg-green-50 border-b border-green-200 px-6 py-2.5 flex items-start justify-between gap-4">
          <ul className="text-green-800 text-[12.5px] space-y-0.5" aria-live="polite">
            {report.map((line) => <li key={line}>{line}</li>)}
          </ul>
          <button
            type="button"
            onClick={onDismissReport}
            className="text-green-600 hover:text-green-800"
            aria-label="Dismiss cleanup summary"
          >
            <CloseIcon />
          </button>
        </div>
      )}
      {repositoryWarnings.length > 0 && (
        <div className="flex-none flex items-start gap-3 border-b border-amber-200 bg-amber-50 px-6 py-2 text-[12px] text-amber-900">
          <details className="flex-1 min-w-0">
            <summary className="cursor-pointer font-medium">
              {repositoryWarnings.length} repository {repositoryWarnings.length === 1 ? 'warning' : 'warnings'} · Worktree results may be incomplete
            </summary>
            <ul className="mt-2 max-h-28 overflow-y-auto space-y-1 break-words">
              {repositoryWarnings.map((warning, index) => <li key={index}>{warning}</li>)}
            </ul>
          </details>
          <button type="button" aria-label="Dismiss repository warnings" onClick={onDismissWarnings}>
            <CloseIcon />
          </button>
        </div>
      )}
      {errors.length > 0 && (
        <div className="flex-none bg-red-50 border-b border-red-200 px-6 py-2.5 flex items-start justify-between gap-4 max-h-48 overflow-y-auto">
          <div className="text-red-700 text-[12.5px] space-y-2 min-w-0 break-words">
            {errors.map((message) => (
              <p key={message} className="whitespace-pre-line">{message}</p>
            ))}
          </div>
          <button
            type="button"
            onClick={onDismissErrors}
            className="text-red-500 hover:text-red-700"
            aria-label="Dismiss error"
          >
            <CloseIcon />
          </button>
        </div>
      )}
    </>
  );
}
