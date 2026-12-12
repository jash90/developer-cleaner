import { useState, useSyncExternalStore } from 'react';
import { useNow } from '../../hooks/useClock';
import { CATEGORIES, shortenHome } from '../../utils/categories';
import type { RemovalProgress, RemovalStage } from '../../utils/removalProgress';
import { formatDuration } from '../../utils/time';
import { Spinner } from '../ui';

const stages: Record<RemovalStage, string> = {
  checking: 'Checking',
  measuring: 'Measuring',
  removing: 'Removing',
  pruning: 'Pruning',
  truncating: 'Truncating',
  verifying: 'Checking remaining size',
  succeeded: 'Completed',
  failed: 'Failed',
};

export function RemovalStatus({ tracker }: { tracker: RemovalProgress }) {
  const { active, startedAt, total, succeeded, failed } = useSyncExternalStore(
    tracker.subscribe, tracker.getSnapshot,
  );
  const [expanded, setExpanded] = useState(false);
  const elapsed = useNow(true) - startedAt;
  const done = succeeded + failed;
  const visible = expanded ? active : active.slice(0, 1);

  return (
    <footer className="flex-none border-t border-slate-200 bg-white px-4 py-3">
      <div className="flex items-center gap-3 tabular-nums">
        <Spinner />
        <span className="font-semibold" role="status">
          Cleanup · {done} of {total} completed
        </span>
        <span className="text-slate-600">{succeeded} succeeded</span>
        {failed > 0 && <span className="font-medium text-red-700">{failed} failed</span>}
        <span className="ml-auto text-slate-500">{formatDuration(elapsed)} elapsed</span>
        {active.length > 1 && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
            className="text-blue-700 hover:underline font-medium"
          >
            {expanded ? 'Show less' : `Show all ${active.length} active`}
          </button>
        )}
      </div>
      <div
        role="progressbar"
        aria-label="Cleanup targets completed"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100"
      >
        <div className="h-full bg-blue-600" style={{ width: `${100 * done / total}%` }} />
      </div>
      <div className="mt-2 max-h-32 overflow-y-auto space-y-1 text-[12px]">
        {visible.length === 0 && (
          <span className="text-slate-500">
            {done === total ? 'Preparing cleanup report…' : 'Preparing next targets…'}
          </span>
        )}
        {visible.map(({ category, path, stage }) => (
          <div className="flex items-center gap-2" key={category + ':' + path}>
            <span className="shrink-0 h-2 w-2 rounded-full" style={{ background: CATEGORIES[category].color }} />
            <span className="shrink-0 text-slate-500">{CATEGORIES[category].label}</span>
            <span className="shrink-0 font-medium">{stages[stage]}</span>
            <span dir="rtl" className="truncate text-left font-mono text-slate-600" title={path}>
              <bdi dir="ltr">{shortenHome(path)}</bdi>
            </span>
          </div>
        ))}
      </div>
    </footer>
  );
}
