import { formatSize } from '../../utils/formatSize';
import { Chip } from '../ui';
import type { RemovalProgress } from '../../utils/removalProgress';
import { RemovalStatus } from './RemovalStatus';

interface SelectionBarProps {
  toolCount: number;
  count: number;
  size: number;
  sizeIsEstimate: boolean;
  dirtyCount: number;
  progress: RemovalProgress | null;
  onClear: () => void;
  onReview: () => void;
}

/** The selection from every screen, and the one way to remove it: through the review drawer. */
export function SelectionBar({
  toolCount,
  count,
  size,
  sizeIsEstimate,
  dirtyCount,
  progress,
  onClear,
  onReview,
}: SelectionBarProps) {
  if (progress) return <RemovalStatus tracker={progress} />;
  if (count === 0) return null;
  return (
    <footer className="h-[50px] flex-none border-t border-slate-200 bg-white flex items-center gap-3 px-4">
      <span className="font-semibold tabular-nums">{count} selected</span>
      <span className="text-slate-400">·</span>
      {count > toolCount && <><span className="tabular-nums">{sizeIsEstimate ? 'at least ' : ''}{formatSize(size)}</span>
      <span className="text-slate-400">to free</span></>}
      {toolCount > 0 && <span className="text-slate-500">{toolCount} tool {toolCount === 1 ? 'action' : 'actions'} · savings vary</span>}
      {dirtyCount > 0 && (
        <Chip tone="danger">{dirtyCount} with uncommitted changes</Chip>
      )}
      <span className="flex-1" />
      <button
        type="button"
        onClick={onClear}
        className="h-8 px-3 rounded-md text-slate-600 hover:bg-slate-100"
      >
        Clear
      </button>
      <button
        type="button"
        onClick={onReview}
        className="h-8 px-3.5 rounded-md bg-slate-900 text-white font-medium hover:bg-slate-800"
      >
        Review and Remove…
      </button>
    </footer>
  );
}
