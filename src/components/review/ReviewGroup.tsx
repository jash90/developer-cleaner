import { useState, type ReactNode } from 'react';
import { formatSize } from '../../utils/formatSize';

interface ReviewGroupProps {
  title: string;
  color: string;
  count: number;
  /** One line under the title, readable while the section is collapsed. */
  summary: string;
  /** Total shown on the right; a string for sizes that are not savings ("1.9 GB on disk"). */
  size: number | string;
  sizeIsEstimate?: boolean;
  defaultOpen?: boolean;
  /** What removing means, then the rows. */
  children: ReactNode;
}

/** One category in the review panel: a single header row that opens to its items. */
export function ReviewGroup({
  title,
  color,
  count,
  summary,
  size,
  sizeIsEstimate = false,
  defaultOpen = false,
  children,
}: ReviewGroupProps) {
  const [open, setOpen] = useState(defaultOpen);
  if (count === 0) return null;
  return (
    <section aria-label={title} className="rounded-xl border border-slate-200 overflow-hidden">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="w-full min-h-[60px] px-4 flex items-center gap-3 text-left bg-white hover:bg-slate-50"
      >
        <span className="w-3 h-3 rounded-full shrink-0" style={{ background: color }} aria-hidden="true" />
        <span className="flex-1 min-w-0">
          <span className="block text-[16px] font-semibold text-slate-900">
            {title} <span className="font-normal text-slate-500 tabular-nums">· {count}</span>
          </span>
          <span className="block text-[13px] text-slate-600 truncate">{summary}</span>
        </span>
        <span className="text-[15px] font-semibold tabular-nums whitespace-nowrap">
          {typeof size === 'string' ? size : <>{sizeIsEstimate ? 'at least ' : ''}{formatSize(size)}</>}
        </span>
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"
          className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}>
          <path d="M6 8l4 4 4-4" fill="none" stroke="#475569" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && <div className="px-4 pb-3 pt-1 border-t border-slate-100 text-[13px] text-slate-700">{children}</div>}
    </section>
  );
}

/** A selected item inside a group: the whole row unticks it. */
export function ReviewItem({ name, detail, size, chip, onUntick }: {
  name: string;
  detail: string;
  size?: number;
  /** Uncommitted work: the one thing shown in red. */
  chip?: 'uncommitted' | null;
  onUntick: () => void;
}) {
  return (
    <li>
      <label className="min-h-[48px] flex items-center gap-3 px-1 rounded-lg hover:bg-slate-50 cursor-pointer" title={detail}>
        <input
          type="checkbox"
          checked
          aria-label={`Keep selected: ${name}`}
          onChange={onUntick}
          className="w-5 h-5 shrink-0 accent-blue-600 cursor-pointer"
        />
        <span className="flex-1 min-w-0">
          <span className="block text-[14px] font-medium text-slate-900 truncate">{name}</span>
          <span className="block text-[12px] text-slate-500 truncate">{detail}</span>
        </span>
        {chip === 'uncommitted' && (
          <span className="shrink-0 rounded-full bg-red-100 px-2.5 py-1 text-[12px] text-red-900">Uncommitted</span>
        )}
        {size !== undefined && (
          <span className="w-[72px] shrink-0 text-right text-[13px] tabular-nums">{formatSize(size)}</span>
        )}
      </label>
    </li>
  );
}
