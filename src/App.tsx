import { ToolsPage } from './components/drilldown/ToolsPage';
import { useCallback, useState } from 'react';
import { useCleanup } from './hooks/useCleanup';
import { useDevCaches } from './hooks/useDevCaches';
import { useDiskSpace } from './hooks/useDiskSpace';
import { useSettings } from './hooks/useSettings';
import { BuildFoldersPage } from './components/drilldown/BuildFoldersPage';
import { CachesPage } from './components/drilldown/CachesPage';
import { NodeModulesPage } from './components/drilldown/NodeModulesPage';
import { WorktreesPage } from './components/drilldown/WorktreesPage';
import { Banners } from './components/layout/Banners';
import { UpdateBanner } from './components/layout/UpdateBanner';
import { useUpdater } from './hooks/useUpdater';
import type { UvOverride } from './types';
import { SelectionBar } from './components/layout/SelectionBar';
import { Toolbar } from './components/layout/Toolbar';
import { Overview } from './components/overview/Overview';
import type { HeroScan } from './components/overview/Hero';
import { ReviewDrawer } from './components/review/ReviewDrawer';
import { SettingsPanel } from './components/SettingsPanel';
import type { View } from './components/view';
import { CATEGORIES, shortenHome } from './utils/categories';

const PAGE_TITLES: Record<Exclude<View['page'], 'overview'>, string> = {
  tools: CATEGORIES.tools.label,
  node: CATEGORIES.node.label,
  build: CATEGORIES.build.label,
  worktrees: CATEGORIES.worktrees.label,
  caches: CATEGORIES.caches.label,
};

const interfaceKey = 'developer-cleaner:interface';

function App() {
  const [consoleMode, setConsoleMode] = useState(() => {
    try { return localStorage.getItem(interfaceKey) === 'console'; }
    catch { return false; }
  });
  const switchInterface = (enabled: boolean) => {
    setConsoleMode(enabled);
    try { localStorage.setItem(interfaceKey, enabled ? 'console' : 'classic'); }
    catch { /* The in-memory choice still works with storage disabled. */ }
  };
  const caches = useDevCaches();
  const cleanup = useCleanup(caches);
  const settings = useSettings();
  const [view, setView] = useState<View>({ page: 'overview' });
  const [reviewOpen, setReviewOpen] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const {
    nodeModules,
    buildArtifacts,
    mergedWorktrees,
    scanPath,
    isScanning,
    isScanningFolders,
    isScanningWorktrees,
    isDeleting,
    canDelete,
    summary,
    selectedWorktreesNeedingConsent,
  } = cleanup;
  const disk = useDiskSpace(scanPath, isScanning || isDeleting);
  // Caches live under the home folder; they count toward the scanned volume only if it holds it.
  const homeDisk = useDiskSpace(null, isScanning || isDeleting);
  const cachesOnDiskVolume = disk !== null && homeDisk !== null && disk.mount_point === homeDisk.mount_point;
  const projectSelectionDisabled = isDeleting || isScanning;

  const updater = useUpdater();
  const closeReview = useCallback(() => setReviewOpen(false), []);
  const confirmRemoval = (uvOverride: UvOverride | null) => {
    setReviewOpen(false);
    void cleanup.deleteSelected(uvOverride);
  };

  const timing = cleanup.folderScanTiming;
  // The folder walk is the long one, so its last duration is the estimate; once it is done,
  // a worktree scan still running shows elapsed time only.
  const heroScan: HeroScan | null = !timing || !(isScanningFolders || isScanningWorktrees || cleanup.tools.scanningProject)
    ? null
    : isScanningFolders
      ? {
        subject: isScanningWorktrees ? 'node_modules, build folders and merged worktrees' : 'node_modules and build folders',
        startedAt: timing.startedAt,
        expectedMs: timing.expectedMs,
        onStop: cleanup.stopScan,
        isStopping: cleanup.isStopping,
      }
      : {
        subject: isScanningWorktrees ? 'merged worktrees' : 'developer tools',
        startedAt: timing.startedAt,
        expectedMs: null,
        onStop: cleanup.stopScan,
        isStopping: cleanup.isStopping,
      };

  const selection = {
    tools: cleanup.tools.selected,
    nodeModules: nodeModules.folders.filter((folder) => nodeModules.selectedPaths.has(folder.path)),
    buildArtifacts: buildArtifacts.targets.filter((target) => buildArtifacts.selectedPaths.has(target.path)),
    worktrees: mergedWorktrees.worktrees.filter((worktree) => mergedWorktrees.selectedPaths.has(worktree.path)),
    caches: caches.targets.filter((target) => caches.selectedIds.has(target.path)),
  };

  const page = (() => {
    switch (view.page) {
      case 'overview':
        return (
          <Overview
            consoleMode={consoleMode}
            cleanup={cleanup}
            caches={caches}
            disk={disk}
            cachesOnVolume={cachesOnDiskVolume}
            scan={heroScan}
            scanLabel={scanPath ? shortenHome(scanPath) : null}
            onNavigate={setView}
            onChooseFolder={() => void cleanup.scan()}
          />
        );
      case 'tools':
        return <ToolsPage tools={cleanup.tools} disabled={projectSelectionDisabled} />;
      case 'node':
        return (
          <NodeModulesPage
            nodeModules={nodeModules}
            scanPath={scanPath}
            state={cleanup.folderListState}
            selectionDisabled={projectSelectionDisabled}
          />
        );
      case 'build':
        return (
          <BuildFoldersPage
            buildArtifacts={buildArtifacts}
            filter={view.filter}
            listBuiltAt={cleanup.foldersListedAt}
            scanPath={scanPath}
            state={cleanup.folderListState}
            selectionDisabled={projectSelectionDisabled}
            onClearFilter={() => setView({ page: 'build', filter: null })}
          />
        );
      case 'worktrees':
        return (
          <WorktreesPage
            mergedWorktrees={mergedWorktrees}
            total={cleanup.totals.worktrees}
            trayMismatch={cleanup.trayMismatch}
            state={cleanup.worktreeListState}
            onRescan={() => void cleanup.rescan()}
            busy={isScanning || isDeleting}
            selectionDisabled={projectSelectionDisabled}
          />
        );
      case 'caches':
        return (
          <CachesPage
            caches={caches}
            filter={view.filter}
            selectionDisabled={isDeleting}
            onClearFilter={() => setView({ page: 'caches', filter: null })}
          />
        );
    }
  })();

  return (
    <div data-interface={consoleMode ? 'console' : 'classic'} className="h-screen flex flex-col bg-slate-50 text-slate-900 text-[13px] overflow-hidden">
      <Toolbar
        quick={cleanup.quick}
        onQuick={cleanup.setQuick}
        pageTitle={view.page === 'overview' ? null : PAGE_TITLES[view.page]}
        onBack={() => setView({ page: 'overview' })}
        scanPath={scanPath}
        isScanning={isScanning}
        scanStopped={cleanup.scanStopped}
        listBuiltAt={cleanup.listBuiltAt}
        canRescan={!isScanning && !isDeleting}
        canChooseFolder={!isScanning && !isDeleting}
        onRescan={() => void cleanup.rescan()}
        onChooseFolder={() => void cleanup.scan()}
        onOpenSettings={() => setShowSettings(true)}
      />
      {isScanning && (
        <div role="status" className="flex-none px-4 py-1.5 bg-blue-50 text-blue-900 text-xs tabular-nums">
          {nodeModules.folders.length + buildArtifacts.targets.length} folders measured · {nodeModules.hits} reused
          {cleanup.tools.scanningProject && <span> · Tools {cleanup.tools.pending} groups remaining</span>}
          {mergedWorktrees.gitProgress && <span> · Git {mergedWorktrees.gitProgress.checked}/{mergedWorktrees.gitProgress.total} · {mergedWorktrees.gitProgress.fetches} fetches · {mergedWorktrees.gitProgress.hits} cached comparisons</span>}
          {cleanup.quick && shortenHome(scanPath ?? '') === '~' && ' · Quick Git scan skips Library, apps and media'}
        </div>
      )}
      {scanPath && !isScanning && !isDeleting && mergedWorktrees.warnings.some(w => w.includes('could not fetch')) && (
        <button className="text-left px-6 py-1 bg-amber-50 text-amber-900 underline"
          onClick={() => void mergedWorktrees.scan(scanPath, cleanup.quick, true)}>Retry failed Git fetches</button>
      )}
      <UpdateBanner
        status={updater.status}
        busy={isScanning || isDeleting}
        onRestart={() => void updater.installAndRestart()}
      />
      <Banners
        repositoryWarnings={mergedWorktrees.warnings}
        onDismissWarnings={mergedWorktrees.clearWarnings}
        report={cleanup.lastReport}
        errors={cleanup.errors}
        onDismissReport={cleanup.clearReport}
        onDismissErrors={cleanup.clearError}
      />
      {/* The tray mismatch lives on the worktree page; elsewhere a short pointer leads there. */}
      {cleanup.trayMismatch && view.page !== 'worktrees' && (
        <div role="status" className="flex-none px-6 py-1.5 bg-amber-50 border-b border-amber-200 text-[12px] text-amber-900 flex items-center gap-3">
          The menu bar counts {cleanup.trayMismatch.trayCount} removable worktrees here, this list shows
          {' '}{cleanup.trayMismatch.windowCount}. The worktree list may be out of date.
          <button
            type="button"
            onClick={() => void cleanup.rescan()}
            disabled={isScanning || isDeleting}
            className="ml-auto h-6 px-2 rounded bg-amber-600 text-white font-medium hover:bg-amber-700 disabled:opacity-50"
          >
            Rescan now
          </button>
        </div>
      )}
      <div className="flex-1 min-h-0 flex flex-col">{page}</div>
      <SelectionBar
        toolCount={selection.tools.length}
        count={summary.totalCount}
        size={summary.totalSize}
        sizeIsEstimate={summary.hasEstimate}
        dirtyCount={selectedWorktreesNeedingConsent.length}
        progress={cleanup.removalProgress}
        onClear={cleanup.clearSelection}
        onReview={() => setReviewOpen(true)}
      />

      <ReviewDrawer
        isOpen={reviewOpen}
        selection={selection}
        project={scanPath}
        conflict={cleanup.conflict}
        totalCount={summary.totalCount}
        totalSize={summary.totalSize}
        sizeIsEstimate={summary.hasEstimate}
        needingConsent={selectedWorktreesNeedingConsent}
        canDelete={canDelete}
        onToggle={{
          tool: cleanup.tools.toggle,
          node: nodeModules.toggleSelection,
          build: buildArtifacts.toggleSelection,
          worktree: mergedWorktrees.toggleSelection,
          cache: caches.toggleSelection,
        }}
        onConfirm={confirmRemoval}
        onClose={closeReview}
      />

      <SettingsPanel
        consoleMode={consoleMode}
        onInterface={switchInterface}
        isOpen={showSettings}
        settings={settings.settings}
        dockToggleAvailable={settings.dockToggleAvailable}
        isBusy={settings.isBusy || !settings.isLoaded}
        error={settings.error}
        onSetHideDock={(hidden) => void settings.setHideDock(hidden)}
        onAddFolder={() => void settings.addFolder()}
        onRemoveFolder={(folder) => void settings.removeFolder(folder)}
        onClose={() => setShowSettings(false)}
        updater={updater}
        updateBlocked={isScanning || isDeleting}
      />
    </div>
  );
}

export default App;
