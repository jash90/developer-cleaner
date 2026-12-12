import { useState } from 'react';
import type { useCleanup } from '../../hooks/useCleanup';
import { useNow } from '../../hooks/useClock';
import type { DiskSpace } from '../../types';
import { CATEGORIES, CATEGORY_ORDER } from '../../utils/categories';
import { formatSize } from '../../utils/formatSize';
import type { ReviewFilter, Suggestion } from '../../utils/suggestions';
import { formatDuration } from '../../utils/time';
import type { View } from '../view';
import type { HeroScan } from './Hero';

const effects: Partial<Record<Suggestion['id'], string>> = {
  'abandoned-stores': 'Removes the old store. The active store stays in place.',
  'clean-worktrees': 'Removes the working directories and their ignored files. Commits stay in Git.',
  'cache-build-folders': 'Tools rebuild their caches. Run tests again to regenerate coverage reports.',
  'old-rust-targets': 'Cargo recompiles dependencies. Save any binaries you still need first.',
  'package-manager-caches': 'Future installs may need network access and private registry credentials.',
};

interface Props {
  cleanup: ReturnType<typeof useCleanup>;
  disk: DiskSpace | null;
  scan: HeroScan | null;
  isApplied: (suggestion: Suggestion) => boolean;
  onReview: (filter: ReviewFilter) => void;
  onNavigate: (view: View) => void;
  onChooseFolder: () => void;
  footnote: string | null;
}

const filters = ['All', 'Quick select', 'Review first'] as const;

export function ConsoleOverview({
  cleanup, disk, scan, isApplied, onReview, onNavigate, onChooseFolder, footnote,
}: Props) {
  const [filter, setFilter] = useState<typeof filters[number]>('All');
  const [focused, setFocused] = useState<Suggestion['id']>();
  const { suggestions, totals, scanPath, isScanning, isDeleting, isScanningCaches } = cleanup;
  const now = useNow(!!scan);
  const rows = suggestions.filter(({ action }) => filter === 'All'
    || (filter === 'Quick select' ? action.type === 'select' : action.type !== 'select'));
  const current = rows.find(row => row.id === focused) ?? rows[0];
  const largest = Math.max(1, ...suggestions.map(row => row.size));
  const busy = isScanning || isDeleting || isScanningCaches;
  const sizes = {
    node: totals.nodeModules, build: totals.buildArtifacts,
    caches: totals.caches, worktrees: totals.worktrees,
  };

  function act(row: Suggestion) {
    if (busy) return;
    if (row.action.type !== 'review') cleanup.applySuggestion(row, !isApplied(row));
    else onReview(row.action.filter);
  }

  return (
    <main className="console-overview">
      <div className="console-summary">
        <div>
          <strong>{cleanup.totalsAreEstimate && '≥ '}{formatSize(totals.total)}</strong>
          <span>{isScanning || isScanningCaches ? ' found so far' : ' reclaimable'}</span>
        </div>
        {scan ? (
          <button disabled={scan.isStopping} onClick={scan.onStop}>
            {scan.isStopping ? 'Stopping…' : 'Stop scan'} · {formatDuration(now - scan.startedAt)}
          </button>
        ) : disk && <span>{formatSize(disk.available_bytes)} free on {disk.volume_name}</span>}
      </div>
      <nav className="console-categories" aria-label="All cleanup categories">
        {CATEGORY_ORDER.map(id => {
          const state = id === 'tools' ? (cleanup.tools.pending ? 'scanning' : 'ready') : id === 'caches' ? (isScanningCaches ? 'scanning' : 'ready')
            : id === 'worktrees' ? cleanup.worktreeListState : cleanup.folderListState;
          return (
            <button key={id} onClick={() => {
              if (id === 'build' || id === 'caches') onNavigate({ page: id, filter: null });
              else onNavigate({ page: id });
            }}>
              <span>{CATEGORIES[id].label} <span aria-hidden="true">↗</span></span>
              <b>{state === 'ready' ? id === 'tools' ? cleanup.tools.actionable.length + (cleanup.tools.actionable.length === 1 ? ' action' : ' actions') : formatSize(sizes[id]) : state === 'waiting' ? '—' : state === 'scanning' ? 'Scanning…' : state}</b>
            </button>
          );
        })}
      </nav>
      <div className="console-heading">
        <h1>Recommendations</h1>
        <div role="group" aria-label="Filter recommendations">
          {filters.map(name => (
            <button key={name} aria-pressed={name === filter} onClick={() => setFilter(name)}>{name}</button>
          ))}
        </div>
      </div>
      {footnote && <p className="console-note">{footnote} {!scanPath &&
        <button disabled={isScanning || isDeleting} onClick={onChooseFolder}>Choose folder…</button>}</p>}
      {current ? <>
        <div className="console-grid console-labels" aria-hidden="true">
          <span /><span>Scope</span><span>Action</span><span /><span>Size</span>
        </div>
        <div role="group" aria-label="Recommendations" className="console-rows">
          {rows.map((row, i) => {
            const active = row.id === current.id;
            const selected = isApplied(row);
            return (
              <button key={row.id} type="button" className="console-grid console-row"
                aria-current={active} aria-controls="recommendation-detail"
                tabIndex={active ? 0 : -1}
                onFocus={() => setFocused(row.id)} onClick={event => event.currentTarget.focus()}
                onKeyDown={event => {
                  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    const next = (i + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
                    event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
                  } else if (event.key === ' ' || event.key === 'Enter') {
                    event.preventDefault();
                    if (event.repeat) return;
                    if (event.key === ' ') act(row);
                    else if (row.action.type === 'review') onReview(row.action.filter);
                    else if (row.category === 'tools') onNavigate({ page: 'tools' });
                    else if (row.category === 'worktrees') onNavigate({ page: 'worktrees' });
                    else onNavigate({ page: 'caches', filter: null });
                  }
                }}>
                <span className="console-index">{selected ? '✓' : String(i + 1).padStart(2, '0')}</span>
                <span className="truncate">{row.title}</span>
                <span>{selected ? 'Selected' : row.action.type === 'select' ? 'Quick select' : row.action.type === 'tool' ? 'Confirm in review' : 'Review first'}</span>
                <span className="console-meter"><span style={{ width: row.size / largest * 100 + '%' }} /></span>
                <b>{row.isEstimate && '≥ '}{formatSize(row.size)}{row.category === 'tools' && ' on disk'}</b>
              </button>
            );
          })}
        </div>
        <section id="recommendation-detail" aria-live="polite">
          <div>
            <span>{CATEGORIES[current.category].label} · {current.count}</span>
            <h2>{current.title}</h2>
          </div>
          <div><h3>Why this suggestion?</h3><p>{current.why}</p></div>
          <div><h3>After removal</h3><p>{effects[current.id] ?? 'Review the exact operation before removal. Disk usage can exceed the space freed.'}</p></div>
          <button disabled={busy} onClick={() => act(current)}>
            {current.action.type === 'review' ? 'Review items →' : isApplied(current) ? 'Deselect' : current.count === 1 ? 'Select' : 'Select group'}
          </button>
        </section>
        <p className="console-keys">↑ ↓ &nbsp; Navigate &nbsp; · &nbsp; Space &nbsp; Select or review &nbsp; · &nbsp; Enter &nbsp; Open list</p>
      </> : <p className="console-note" role="status">{busy ? 'Checking for recommendations…'
        : filter === 'All' ? 'No recommendations yet. Browse a category above to inspect individual items.'
          : 'No recommendations match this filter.'}</p>}
    </main>
  );
}
