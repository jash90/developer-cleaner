import type { ToolTarget } from '../../hooks/useToolInventory';
import { ToolReview } from './ToolReview';
import { useToolChecks } from '../../hooks/useToolChecks';
import { toolApproval } from '../../utils/toolChecks';
import { useEffect, useRef, useState } from 'react';
import type { BuildArtifact, CacheTarget, MergedWorktree, NodeModulesFolder, UvOverride } from '../../types';
import { BUILD_KINDS, CATEGORIES, cacheMethodLabel, shortenHome } from '../../utils/categories';
import { categoryTotals } from '../../utils/cleanupSummary';
import { formatSize } from '../../utils/formatSize';
import { ReviewGroup, ReviewItem } from './ReviewGroup';

export interface ReviewSelection {
  tools: ToolTarget[];
  nodeModules: NodeModulesFolder[];
  buildArtifacts: BuildArtifact[];
  worktrees: MergedWorktree[];
  caches: CacheTarget[];
}

interface ReviewDrawerProps {
  project: string | null;
  conflict: string | null;
  isOpen: boolean;
  selection: ReviewSelection;
  totalCount: number;
  totalSize: number;
  sizeIsEstimate: boolean;
  /** Selected worktrees with uncommitted changes: consent is given for these, by name. */
  needingConsent: MergedWorktree[];
  canDelete: boolean;
  onToggle: {
    tool: (id: string) => void;
    node: (path: string) => void;
    build: (path: string) => void;
    worktree: (path: string) => void;
    cache: (path: string) => void;
  };
  onConfirm: (uvOverride: UvOverride | null) => void;
  onClose: () => void;
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

export function ReviewDrawer(props: ReviewDrawerProps) {
  return props.isOpen ? <ReviewDrawerBody {...props} /> : null;
}

function ReviewDrawerBody({
  project, conflict,
  selection,
  totalCount,
  totalSize,
  sizeIsEstimate,
  needingConsent,
  canDelete,
  onToggle,
  onConfirm,
  onClose,
}: ReviewDrawerProps) {
  // Previews run on their own; only tools without one need the shared scope tick.
  const { checks, retry, checkingId } = useToolChecks(selection.tools, project);
  // Each answer is tied to the exact set it was given for: unticking or adding an item asks again.
  const scopeKey = selection.tools.filter((tool) => !tool.preview).map((tool) => tool.id).sort().join('\n');
  const [scopeAnswer, setScopeAnswer] = useState<string | null>(null);
  const scopeAcknowledged = scopeAnswer === scopeKey;
  const toolState = toolApproval(selection.tools, checks, scopeAcknowledged);
  const unpreviewed = selection.tools.filter((tool) => !tool.preview);
  const failedChecks = selection.tools.filter((tool) => checks.get(tool.id)?.status === 'failed');
  const pending = toolState.pending;
  // The scan's default for uv is a full `uv cache clean`; review can narrow it to a prune or,
  // when long-running uvx processes hold the lock, widen it to `--force`.
  const [uvPruneOnly, setUvPruneOnly] = useState(false);
  const [uvForce, setUvForce] = useState(false);
  const uv = selection.caches.find((target) => target.id === 'uv-cache');
  const uvBusy = uv?.busy_by ?? [];
  const uvArgs = uvPruneOnly ? ['cache', 'prune'] : uvForce && uvBusy.length > 0 ? ['cache', 'clean', '--force'] : ['cache', 'clean'];
  const panel = useRef<HTMLElement>(null);
  // Taken while rendering, before "Keep Everything" takes focus, so closing can give it back.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      // A modal keeps Tab and Shift+Tab inside it; the page behind stays out of reach.
      if (event.key !== 'Tab' || !panel.current) return;
      const focusable = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const inside = active !== null && panel.current.contains(active);
      if (event.shiftKey && (active === first || !inside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !inside)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Deferred, so the remount StrictMode does in development does not pull focus out.
      setTimeout(() => {
        if (!mounted.current && opener?.isConnected) opener.focus();
      }, 0);
    };
  }, [opener]);

  const toCandidate = (item: { path: string; reclaimable_size: number }) => ({
    path: item.path,
    size: item.reclaimable_size,
  });
  const parts = categoryTotals({
    nodeModules: selection.nodeModules.map(toCandidate),
    buildArtifacts: selection.buildArtifacts.map(toCandidate),
    worktrees: selection.worktrees,
    caches: selection.caches.map(toCandidate),
  });
  const kindLines = BUILD_KINDS
    .map((info) => ({ ...info, count: selection.buildArtifacts.filter((item) => item.kind === info.kind).length }))
    .filter((info) => info.count > 0);
  const staleCount = selection.worktrees.filter((worktree) => worktree.state === 'stale').length;
  // The acknowledgement is remounted whenever the named worktrees change — including when one
  // is unticked here — so a tick given for one set never carries over to another.
  const consentKey = needingConsent.map((worktree) => worktree.path).sort().join('\n');

  const [discardAnswer, setDiscardAnswer] = useState<string | null>(null);
  const discardAcknowledged = needingConsent.length === 0 || discardAnswer === consentKey;
  const askDiscard = needingConsent.length > 0 && !discardAcknowledged;
  const askScope = unpreviewed.length > 0 && !scopeAcknowledged;
  const decisions = [Boolean(conflict), askDiscard, askScope, failedChecks.length > 0].filter(Boolean).length;
  const previewed = selection.tools.length - toolState.unchecked;
  const allowed = canDelete && totalCount > 0 && pending === 0 && !conflict && discardAcknowledged;
  const projectBytes = totalCount > selection.tools.length;
  const toolBytes = selection.tools.reduce((sum, tool) => sum + (tool.bytes ?? 0), 0);
  const footerNote = toolState.checking > 0
    ? 'Checking the tools. Nothing runs before you press Remove.'
    : decisions > 0
      ? `Answer the ${decisions === 1 ? 'question' : `${decisions} questions`} at the top to continue.`
      : needingConsent.length > 0
        ? `Uncommitted changes in ${needingConsent.length} ${needingConsent.length === 1 ? 'worktree' : 'worktrees'} will be lost.`
        : 'Everything selected can be rebuilt or downloaded again.';

  return (
    <div className="fixed inset-0 z-40">
      <button type="button" aria-label="Close review" className="absolute inset-0 bg-black/20" onClick={onClose} />
      <aside
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="review-title"
        className="absolute right-0 top-0 bottom-0 w-[640px] max-w-full bg-white shadow-2xl border-l border-slate-200 flex flex-col"
      >
        <div className="px-6 pt-6 pb-4 border-b border-slate-200">
          <h2 id="review-title" className="text-[22px] leading-7 font-semibold tabular-nums">
            Review {totalCount} {totalCount === 1 ? 'item' : 'items'}{projectBytes && <> · {sizeIsEstimate ? 'at least ' : ''}{formatSize(totalSize)}</>}
          </h2>
          <p className="mt-1 text-[14px] text-slate-600">
            Untick anything you want to keep. Tool checks run on their own.
          </p>
          {previewed > 0 && (
            <div className="mt-3 flex items-center gap-3 text-[13px] text-slate-700" role="status">
              <span className="flex-1 h-2 rounded-full bg-slate-200 overflow-hidden">
                <span className="block h-2 bg-green-600 transition-all"
                  style={{ width: `${Math.round(((previewed - toolState.checking) / previewed) * 100)}%` }} />
              </span>
              <span className="tabular-nums">
                {toolState.checking > 0 ? `Checking tools ${previewed - toolState.checking}/${previewed}` : 'Tool checks done'}
              </span>
            </div>
          )}
        </div>

        {/* A tab stop of its own, so the list scrolls from the keyboard and the focus trap knows it. */}
        <div
          tabIndex={0}
          role="region"
          aria-label="Selected items"
          className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-4 text-[13px] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500/40"
        >
          {totalCount === 0 && <p className="py-6 text-slate-500">Nothing is selected.</p>}

          {decisions > 0 && (
            <section aria-label="Questions before removing" className="space-y-3">
              <h3 className="text-[16px] font-semibold">
                {decisions === 1 ? '1 question before removing' : `${decisions} questions before removing`}
              </h3>
              {conflict && (
                <div role="alert" className="rounded-xl border border-orange-200 bg-orange-50 p-4 text-[14px] leading-5 text-orange-950">
                  {conflict}
                </div>
              )}
              {askDiscard && (
                <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 space-y-3">
                  <p className="text-[14px] leading-5 text-red-900">
                    <b>{needingConsent.length === 1 ? '1 worktree has' : `${needingConsent.length} worktrees have`} uncommitted changes</b> that are in no commit:{' '}
                    {needingConsent.map((worktree) => `${worktree.branch} · ${worktree.repository_name}`).join(', ')}.
                  </p>
                  <div className="flex gap-3">
                    <button type="button" onClick={() => needingConsent.forEach((worktree) => onToggle.worktree(worktree.path))}
                      className="flex-1 min-h-[48px] rounded-xl bg-slate-900 text-white text-[15px] font-semibold hover:bg-slate-800">
                      Keep {needingConsent.length === 1 ? 'it' : `these ${needingConsent.length}`}
                    </button>
                    <button type="button" onClick={() => setDiscardAnswer(consentKey)}
                      className="flex-1 min-h-[48px] rounded-xl border border-red-700 bg-white text-red-700 text-[15px] font-semibold hover:bg-red-50">
                      Discard their changes
                    </button>
                  </div>
                </div>
              )}
              {askScope && (
                <div className="rounded-xl border border-violet-200 bg-violet-50 p-4 space-y-3">
                  <p className="text-[14px] leading-5 text-violet-950">
                    <b>{unpreviewed.length === 1 ? '1 tool action has' : `${unpreviewed.length} tool actions have`} no preview</b>
                    {' '}({unpreviewed.slice(0, 3).map((tool) => tool.label).join(', ')}{unpreviewed.length > 3 ? '…' : ''}).
                    {' '}CI or projects outside the scanned folders may still use them.
                  </p>
                  <div className="flex gap-3">
                    <button type="button" onClick={() => unpreviewed.forEach((tool) => onToggle.tool(tool.id))}
                      className="flex-1 min-h-[48px] rounded-xl bg-slate-900 text-white text-[15px] font-semibold hover:bg-slate-800">
                      Keep {unpreviewed.length === 1 ? 'it' : 'them'}
                    </button>
                    <button type="button" onClick={() => setScopeAnswer(scopeKey)}
                      className="flex-1 min-h-[48px] rounded-xl border border-violet-700 bg-white text-violet-800 text-[15px] font-semibold hover:bg-violet-100">
                      Run {unpreviewed.length === 1 ? 'it' : 'them'} too
                    </button>
                  </div>
                </div>
              )}
              {failedChecks.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3">
                  <p className="text-[14px] leading-5 text-amber-950">
                    <b>{failedChecks.length === 1 ? '1 tool check failed' : `${failedChecks.length} tool checks failed`}</b>
                    {' '}({failedChecks.map((tool) => tool.label).join(', ')}). Open Developer tools below for the message.
                  </p>
                  <div className="flex gap-3">
                    <button type="button" onClick={() => failedChecks.forEach((tool) => onToggle.tool(tool.id))}
                      className="flex-1 min-h-[48px] rounded-xl bg-slate-900 text-white text-[15px] font-semibold hover:bg-slate-800">
                      Keep {failedChecks.length === 1 ? 'it' : 'them'}
                    </button>
                    <button type="button" onClick={() => failedChecks.forEach((tool) => retry(tool.id))}
                      className="flex-1 min-h-[48px] rounded-xl border border-amber-700 bg-white text-amber-900 text-[15px] font-semibold hover:bg-amber-100">
                      Check again
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          <ReviewGroup
            title="Developer caches"
            color={CATEGORIES.caches.color}
            count={selection.caches.length}
            summary="Downloaded again when needed"
            size={parts.caches}
            sizeIsEstimate={sizeIsEstimate}
          >
            <ul>
              {selection.caches.map((target) => (
                <ReviewItem key={target.path} name={target.label}
                  detail={`${target === uv ? `uv ${uvArgs.join(' ')}` : cacheMethodLabel(target)}${target !== uv && target.note ? ` · ${target.note}` : ''}`}
                  size={target.allocated_size} onUntick={() => onToggle.cache(target.path)} />
              ))}
            </ul>
            {uv && (
              <div className="mt-2 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-950">
                <p>
                  {uvPruneOnly
                    ? 'uv: only unused entries are removed. Most of a working cache is still referenced, so this usually frees little.'
                    : 'uv: all cached packages are removed. Project virtual environments and installed uv tools keep working; future installs download again.'}
                </p>
                <label className="min-h-[40px] flex items-center gap-3 cursor-pointer">
                  <input type="checkbox" className="w-5 h-5 accent-blue-600" checked={uvPruneOnly}
                    onChange={(event) => setUvPruneOnly(event.target.checked)} />
                  <span>Only prune unused entries</span>
                </label>
                {uvBusy.length > 0 && (
                  <div className="space-y-1">
                    <p>
                      {uvBusy.length === 1 ? 'This uv process uses' : `These ${uvBusy.length} uv processes use`} the cache. Tools started with uvx from the cache, such as <span className="font-mono">uvx --from git+…</span> MCP servers, may fail until you restart them. If one holds the cache lock, uv refuses to clean:
                    </p>
                    <ul className="max-h-24 overflow-y-auto font-mono text-[11.5px]">
                      {uvBusy.map((process) => <li key={process} className="truncate" title={process}>{process}</li>)}
                    </ul>
                    {!uvPruneOnly && (
                      <label className="min-h-[40px] flex items-center gap-3 cursor-pointer">
                        <input type="checkbox" className="w-5 h-5 accent-blue-600" checked={uvForce}
                          onChange={(event) => setUvForce(event.target.checked)} />
                        <span><b>Clean even while uv is running</b> (<span className="font-mono">--force</span>)</span>
                      </label>
                    )}
                  </div>
                )}
              </div>
            )}
          </ReviewGroup>

          <ReviewGroup
            title="Build folders"
            color={CATEGORIES.build.color}
            count={selection.buildArtifacts.length}
            summary={kindLines.map((info) => `${info.label} ${info.count}`).join(' · ')}
            size={parts.buildArtifacts}
          >
            <ul className="space-y-1 py-1">
              {kindLines.map((info) => (
                <li key={info.kind}><b className="text-slate-900">{info.label}</b> · {info.count} — {info.cost}</li>
              ))}
            </ul>
            <ul className="max-h-72 overflow-y-auto">
              {selection.buildArtifacts.map((artifact) => (
                <ReviewItem key={artifact.path} name={artifact.parent_project} detail={shortenHome(artifact.path)}
                  size={artifact.reclaimable_size} onUntick={() => onToggle.build(artifact.path)} />
              ))}
            </ul>
          </ReviewGroup>

          <ReviewGroup
            title="node_modules"
            color={CATEGORIES.node.color}
            count={selection.nodeModules.length}
            summary="Deleted permanently; the next install restores them"
            size={parts.nodeModules}
          >
            <ul className="max-h-72 overflow-y-auto">
              {selection.nodeModules.map((folder) => (
                <ReviewItem key={folder.path} name={folder.parent_project} detail={shortenHome(folder.path)}
                  size={folder.reclaimable_size} onUntick={() => onToggle.node(folder.path)} />
              ))}
            </ul>
          </ReviewGroup>

          <ReviewGroup
            title="Merged worktrees"
            color={CATEGORIES.worktrees.color}
            count={selection.worktrees.length}
            summary={needingConsent.length > 0
              ? `${needingConsent.length} with uncommitted changes · Git branches stay`
              : 'Files go, including ignored files; Git branches stay'}
            size={parts.worktrees}
          >
            {staleCount > 0 && <p className="py-1">{staleCount} already gone from disk: only the leftover Git registration is pruned.</p>}
            <ul className="max-h-72 overflow-y-auto">
              {selection.worktrees.map((worktree) => (
                <ReviewItem key={worktree.path} name={`${worktree.branch} · ${worktree.repository_name}`}
                  detail={shortenHome(worktree.path)} size={worktree.size}
                  chip={worktree.is_dirty ? 'uncommitted' : null} onUntick={() => onToggle.worktree(worktree.path)} />
              ))}
            </ul>
          </ReviewGroup>

          <ReviewGroup
            title="Developer tools"
            color={CATEGORIES.tools.color}
            count={selection.tools.length}
            summary={toolState.checking > 0
              ? `Checking ${previewed - toolState.checking} of ${previewed} automatically`
              : 'Checks ran automatically · run through each tool'}
            size={`${formatSize(toolBytes)} on disk`}
            defaultOpen
          >
            <p className="py-1 text-slate-600">Not counted in the total. Moving files to Trash frees space after you empty it.</p>
            {selection.tools.map(item => (
              <ToolReview key={item.id} item={item} check={checks.get(item.id)} checking={checkingId === item.id}
                onRetry={() => retry(item.id)} onUntick={() => onToggle.tool(item.id)} />
            ))}
          </ReviewGroup>
        </div>

        <div className="px-6 pt-3 pb-5 border-t border-slate-200 space-y-3">
          <p role="status" className="text-[13px] text-slate-600">{footerNote}</p>
          <div className="flex gap-3">
            <button
              type="button"
              // The safe choice is the default: Return keeps everything.
              autoFocus
              onClick={onClose}
              className="flex-1 min-h-[48px] rounded-xl border border-slate-300 text-[15px] font-semibold hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus:ring-2 focus:ring-blue-500/40"
            >
              Keep everything
            </button>
            <button
              type="button"
              onClick={() => onConfirm(uv ? { path: uv.path, args: uvArgs } : null)}
              disabled={!allowed}
              className="flex-[1.4] min-h-[48px] rounded-xl bg-red-700 text-white text-[15px] font-semibold hover:bg-red-800 disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed"
            >
              {needingConsent.length > 0 ? 'Remove and discard changes' : projectBytes ? `Remove ${formatSize(totalSize)}` : 'Remove'}
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
