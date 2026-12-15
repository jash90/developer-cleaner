import type { ToolTarget } from '../../hooks/useToolInventory';
import { shortenHome } from '../../utils/categories';
import { formatSize } from '../../utils/formatSize';
import type { ToolCheck } from '../../utils/toolChecks';

function CheckStatus({ item, check, checking, onRetry }: {
  item: ToolTarget; check: ToolCheck | undefined; checking: boolean; onRetry: () => void;
}) {
  if (!item.preview) {
    return <span className="shrink-0 rounded-full bg-violet-100 px-2.5 py-1 text-[12px] text-violet-900">Scope check below</span>;
  }
  if (!check) {
    return <span className="shrink-0 rounded-full bg-slate-100 px-2.5 py-1 text-[12px] text-slate-700">{checking ? 'Checking…' : 'Waiting…'}</span>;
  }
  if (check.status === 'ok') {
    return <span className="shrink-0 rounded-full bg-green-100 px-2.5 py-1 text-[12px] text-green-900">Checked</span>;
  }
  return (
    <button type="button" onClick={onRetry}
      className="shrink-0 min-h-[32px] rounded-full bg-red-100 px-3 text-[12px] font-medium text-red-900 hover:bg-red-200">
      Check failed · Retry
    </button>
  );
}

/** One selected tool. Its read-only preview runs on its own; commands stay one click away. */
export function ToolReview({ item, check, checking, onRetry, onUntick }: {
  item: ToolTarget;
  check: ToolCheck | undefined;
  /** Its preview is the one running now. */
  checking: boolean;
  onRetry: () => void;
  onUntick: () => void;
}) {
  const busy = checking;
  return (
    <section className="py-2 border-b border-slate-100 break-words">
      <div className="flex items-center gap-3 min-h-[48px]">
        <input type="checkbox" checked onChange={onUntick} disabled={busy} aria-label={`Keep ${item.label}`}
          className="w-5 h-5 shrink-0 accent-blue-600 cursor-pointer disabled:cursor-not-allowed" />
        <div className="flex-1 min-w-0">
          <div className="text-[14px] font-semibold text-slate-900 truncate">{item.label}</div>
          {item.path && <div className="text-[12px] text-slate-500 truncate" title={item.path}>{shortenHome(item.path)}</div>}
        </div>
        <CheckStatus item={item} check={check} checking={checking} onRetry={onRetry} />
        {item.bytes !== null && <span className="w-[72px] shrink-0 text-right text-[13px] tabular-nums">{formatSize(item.bytes)}</span>}
      </div>
      <details className="ml-8 text-[12.5px] text-slate-600">
        <summary className="cursor-pointer min-h-[32px] flex items-center text-blue-700">Show commands and effect</summary>
        <div className="space-y-1.5 pb-2">
          <p className="text-amber-800">{item.note}</p>
          {(item.group === 'android' || item.group === 'rust') && <p>Check CI and projects outside the scanned folders.</p>}
          {item.preview && <p>Check (read-only, runs automatically): <code className="break-all">{item.preview}</code></p>}
          {check && (
            <pre role="status" className="whitespace-pre-wrap break-all text-[11.5px] max-h-40 overflow-auto bg-slate-50 rounded p-2">{check.output}</pre>
          )}
          <p>Runs on Remove: <code className="break-all">{item.action}</code></p>
        </div>
      </details>
    </section>
  );
}
