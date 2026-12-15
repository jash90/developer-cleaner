import { toolConflict, toolSuggestions } from '../utils/toolSelection';
import { useToolInventory } from './useToolInventory';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import type { useDevCaches } from './useDevCaches';
import { useMergedWorktrees } from './useMergedWorktrees';
import { useNodeModules, type NodeModulesDeletion } from './useNodeModules';
import { useBuildArtifacts, type BuildArtifactDeletion } from './useBuildArtifacts';
import {
  categoryTotals,
  countOutcome,
  countRemovableWorktrees,
  createCleanupSummary,
  detectTrayMismatch,
  formatCleanupReport,
  isSelectableWorktree,
  runCleanupDeletion,
  runCleanupScans,
  runUnifiedCleanup,
  worktreesNeedingConsent,
} from '../utils/cleanupSummary';
import { createRemovalProgress, type RemovalProgress } from '../utils/removalProgress';
import { formatSize } from '../utils/formatSize';
import { isPruneTarget } from '../utils/categories';
import { computeSuggestions, guardSelection, type Suggestion } from '../utils/suggestions';
import { createStopGate } from '../utils/scanStop';
import { listState } from '../utils/scanState';
import { readLastScanDuration, saveLastScanDuration } from './scanTiming';
import type { TrayStats, UvOverride, WorktreeDeleteResult } from '../types';

/**
 * Ask the menu bar to recount. The count doubles as a check on the window's own list, and a
 * failed request is not worth surfacing: the next scheduled refresh arrives anyway.
 */
function refreshTray() {
  void invoke('refresh_tray_now').catch(() => {});
}

/**
 * Coordinates all three cleanup categories behind one "Remove Selected". The cache hook is
 * passed in rather than created here because its panel also works with no folder scanned.
 */
function toReclaimable(item: { path: string; reclaimable_size: number }) {
  return { path: item.path, size: item.reclaimable_size };
}

export function useCleanup(caches: ReturnType<typeof useDevCaches>) {
  const tools = useToolInventory();
  const { scan: scanTools, stop: stopTools, clear: clearTools, toggle: toggleTool,
    selected: selectedTools, selectedIds: selectedToolIds, refresh: refreshTools } = tools;
  const [toolErrors, setToolErrors] = useState<string[]>([]);
  const nodeModules = useNodeModules();
  const buildArtifacts = useBuildArtifacts();
  const mergedWorktrees = useMergedWorktrees();
  const scanNodeModulesOnly = nodeModules.scan;
  const replaceBuildArtifacts = buildArtifacts.replace;
  const deleteBuildArtifacts = buildArtifacts.deleteSelected;
  const reconcileBuildArtifacts = buildArtifacts.reconcileAfterCleanup;
  const clearBuildArtifactsError = buildArtifacts.clearError;
  const [quick, setQuick] = useState(true);
  const scanGit = mergedWorktrees.scan;
  const scanMergedWorktrees = useCallback((path: string) => scanGit(path, quick), [scanGit, quick]);
  const deleteNodeModules = nodeModules.deleteSelected;
  const reconcileNodeModules = nodeModules.reconcileAfterCleanup;
  const deleteMergedWorktrees = mergedWorktrees.deleteSelected;
  const clearNodeModulesError = nodeModules.clearError;
  const clearMergedWorktreesError = mergedWorktrees.clearError;
  const blockedWorktrees = mergedWorktrees.blockedReasons;
  const {
    targets: cacheTargets,
    selectedIds: selectedCachePaths,
    isCleaning: isCleaningCaches,
    isScanning: isScanningCaches,
    error: cachesError,
    cleanSelected: cleanCaches,
    clearError: clearCachesError,
    setPathsSelected: setCachePathsSelected,
    deselectAll: deselectAllCaches,
  } = caches;
  const [lastReport, setLastReport] = useState<string[] | null>(null);
  const [scanPath, setScanPath] = useState<string | null>(null);
  const [isSelectingDirectory, setIsSelectingDirectory] = useState(false);
  const [removalProgress, setRemovalProgress] = useState<RemovalProgress | null>(null);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const deletionInProgress = useRef(false);
  // Menu bar counts from before the list was last rebuilt describe a different moment, so only
  // the ones that arrive afterwards are compared with it.
  const [trayStats, setTrayStats] = useState<{ stats: TrayStats; receivedAt: number } | null>(null);
  const [listBuiltAt, setListBuiltAt] = useState(0);
  // When the folder walk's list arrived. Build-folder ages are judged against it, so they are
  // right as soon as that list is shown, without waiting for the slower worktree scan.
  const [foldersListedAt, setFoldersListedAt] = useState(0);
  // When the running folder scan started and how long the last full one of this folder took,
  // so a long scan can show progress against something real.
  const [folderScanTiming, setFolderScanTiming] = useState<{
    startedAt: number;
    expectedMs: number | null;
  } | null>(null);

  // One walk finds node_modules and build folders; the build folders go to their own list.
  const scanNodeModules = useCallback(async (path: string) => {
    replaceBuildArtifacts([]);
    const startedAt = Date.now();
    setFolderScanTiming({ startedAt, expectedMs: readLastScanDuration(path) });
    const result = await scanNodeModulesOnly(path, quick, replaceBuildArtifacts);
    if (result) saveLastScanDuration(path, Date.now() - startedAt);
    setFoldersListedAt(Date.now());
    replaceBuildArtifacts(result?.build_artifacts ?? []);
  }, [replaceBuildArtifacts, scanNodeModulesOnly, quick]);

  useEffect(() => {
    const unlisten = listen<TrayStats>('tray-stats', (event) => {
      setTrayStats({ stats: event.payload, receivedAt: Date.now() });
    });
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);

  // Each scan reports on its own, so a category is shown as soon as its own scan returns
  // instead of waiting for the slowest one. `isScanning` is the union, for disabling actions.
  const isScanningFolders = nodeModules.isScanning;
  const isScanningWorktrees = mergedWorktrees.isScanning;
  const isScanning = isSelectingDirectory || isScanningFolders || isScanningWorktrees || tools.scanningProject;

  // Stop ends the folder and worktree scans running now (each returns "stopped" and shows
  // nothing partial); the caches scan is short and is left to finish. A scan started later
  // is never affected: the backend hands each scan its own generation.
  const [stopRequested, setStopRequested] = useState(false);
  const isStopping = stopRequested && (isScanningFolders || isScanningWorktrees);
  // A new scan waits for a stop still in flight, so that stop cannot end the new scan.
  const [stopGate] = useState(() => createStopGate(() => invoke('cancel_scan')));
  const stopScan = useCallback(() => {
    setStopRequested(true);
    stopTools();
    void stopGate.stop().catch(() => setStopRequested(false));
  }, [stopGate, stopTools]);
  const scanStopped = !isScanningFolders && !isScanningWorktrees
    && (nodeModules.wasStopped || mergedWorktrees.wasStopped || tools.errors.some(key => tools.results[key]?.error === 'Scan stopped'));
  // Whether each list is a finished answer; an empty list means "none found" only when ready.
  const folderListState = listState({
    scanPath,
    scanning: isScanningFolders,
    stopped: nodeModules.wasStopped,
    failed: Boolean(nodeModules.error) && nodeModules.folders.length === 0,
  });
  const worktreeListState = listState({
    scanPath,
    scanning: isScanningWorktrees,
    stopped: mergedWorktrees.wasStopped,
    failed: mergedWorktrees.scanFailed,
  });
  const isDeleting = removalProgress !== null
    || nodeModules.isDeleting
    || buildArtifacts.isDeleting
    || mergedWorktrees.isDeleting
    || isCleaningCaches;
  // Kept apart from `isScanning`, which drives the full-page scan screen for the folder scan.
  const conflict = toolConflict(selectedTools, [
    ...nodeModules.selectedPaths, ...buildArtifacts.selectedPaths, ...mergedWorktrees.selectedPaths, ...selectedCachePaths,
  ]);
  const canDelete = !isDeleting && !isScanning && !isScanningCaches && !conflict;

  const selectedCaches = useMemo(
    () => cacheTargets.filter((target) => selectedCachePaths.has(target.path)),
    [cacheTargets, selectedCachePaths],
  );

  // Totals count what a delete frees (`reclaimable_size`), the figure each row shows; the
  // logical size counts hard-linked and sparse data that deleting does not give back.
  const baseSummary = useMemo(() => createCleanupSummary({
    nodeModules: nodeModules.folders
      .filter((folder) => nodeModules.selectedPaths.has(folder.path))
      .map(toReclaimable),
    buildArtifacts: buildArtifacts.targets
      .filter((target) => buildArtifacts.selectedPaths.has(target.path))
      .map(toReclaimable),
    worktrees: mergedWorktrees.worktrees.filter((worktree) => (
      mergedWorktrees.selectedPaths.has(worktree.path)
    )),
    caches: selectedCaches.map((target) => ({
      path: target.path,
      size: target.reclaimable_size,
      isEstimate: target.cleanup.type === 'external_command',
    })),
  }), [
    mergedWorktrees.selectedPaths,
    mergedWorktrees.worktrees,
    nodeModules.folders,
    nodeModules.selectedPaths,
    buildArtifacts.selectedPaths,
    buildArtifacts.targets,
    selectedCaches,
  ]);

  const summary = { ...baseSummary, totalCount: baseSummary.totalCount + selectedTools.length };

  // Everything that could be removed right now, split by category; each byte counted once.
  const totals = useMemo(() => categoryTotals({
    nodeModules: nodeModules.folders.map(toReclaimable),
    buildArtifacts: buildArtifacts.targets.map(toReclaimable),
    worktrees: mergedWorktrees.worktrees.filter((worktree) => (
      isSelectableWorktree(worktree) && !blockedWorktrees.has(worktree.path)
    )),
    caches: cacheTargets.map(toReclaimable),
  }), [
    blockedWorktrees,
    mergedWorktrees.worktrees,
    nodeModules.folders,
    buildArtifacts.targets,
    cacheTargets,
  ]);
  // A prune hands the cache to its own tool, which frees an amount known only once it has run.
  const totalsAreEstimate = cacheTargets.some(isPruneTarget);

  // A category's list is known once its own scan has returned for the chosen folder.
  const folderScanDone = scanPath !== null && !isSelectingDirectory && !isScanningFolders;
  const worktreeScanDone = scanPath !== null && !isSelectingDirectory && !isScanningWorktrees;
  const baseSuggestions = useMemo(() => computeSuggestions({
    buildArtifacts: folderScanDone ? buildArtifacts.targets : null,
    worktrees: worktreeScanDone ? mergedWorktrees.worktrees : null,
    blockedWorktreePaths: blockedWorktrees,
    caches: isScanningCaches ? null : cacheTargets,
    // Ages are judged against when the list was built, not a clock that moves during render.
    nowSeconds: foldersListedAt / 1000,
  }), [
    blockedWorktrees,
    buildArtifacts.targets,
    cacheTargets,
    folderScanDone,
    foldersListedAt,
    isScanningCaches,
    mergedWorktrees.worktrees,
    worktreeScanDone,
  ]);

  const recommendations = useMemo(() => toolSuggestions(tools.rows), [tools.rows]);
  const suggestions = [...baseSuggestions.slice(0, 1), ...recommendations, ...baseSuggestions.slice(1)];
  const setWorktreePathsSelected = mergedWorktrees.setPathsSelected;
  /** A suggestion's "Select": adds only what still passes its rule, never while busy. */
  const applySuggestion = useCallback((suggestion: Suggestion, selected = true) => {
    if (isScanning || isDeleting || isScanningCaches) return;
    const { action } = suggestion;
    if (action.type === 'tool') {
      if (selectedToolIds.has(action.id) !== selected) toggleTool(action.id);
      return;
    }
    if (action.type !== 'select') return;
    const paths = guardSelection(action, {
      worktrees: mergedWorktrees.worktrees,
      caches: cacheTargets,
      blockedWorktreePaths: blockedWorktrees,
    });
    if (action.category === 'worktrees') setWorktreePathsSelected(paths, selected);
    else setCachePathsSelected(paths, selected);
  }, [
    blockedWorktrees,
    cacheTargets,
    isDeleting,
    isScanning,
    isScanningCaches,
    mergedWorktrees.worktrees,
    setCachePathsSelected,
    setWorktreePathsSelected, selectedToolIds, toggleTool,
  ]);

  const deselectAllNodeModules = nodeModules.deselectAll;
  const deselectAllBuildArtifacts = buildArtifacts.deselectAll;
  const deselectAllWorktrees = mergedWorktrees.deselectAll;
  const clearSelection = useCallback(() => {
    deselectAllNodeModules();
    deselectAllBuildArtifacts();
    deselectAllWorktrees();
    deselectAllCaches();
    clearTools();
  }, [clearTools, deselectAllBuildArtifacts, deselectAllCaches, deselectAllNodeModules, deselectAllWorktrees]);

  const selectedWorktreesNeedingConsent = useMemo(() => worktreesNeedingConsent(
    mergedWorktrees.worktrees.filter((worktree) => (
      mergedWorktrees.selectedPaths.has(worktree.path)
    )),
  ), [mergedWorktrees.selectedPaths, mergedWorktrees.worktrees]);

  const scan = useCallback(async () => {
    if (isScanning || isDeleting) return;

    setIsSelectingDirectory(true);
    setPickerError(null);
    setLastReport(null);

    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: 'Select folder to scan for cleanup candidates',
      });

      if (!selected) return;

      const path = selected as string;
      setScanPath(path);
      await stopGate.settled();
      setStopRequested(false);
      scanTools(path);
      await runCleanupScans(path, scanNodeModules, scanMergedWorktrees);
      setListBuiltAt(Date.now());
      refreshTray();
    } catch (err) {
      setPickerError(`Failed to open directory picker: ${err}`);
    } finally {
      setIsSelectingDirectory(false);
    }
  }, [isDeleting, isScanning, scanMergedWorktrees, scanNodeModules, scanTools, stopGate]);

  /** Scan the same folder again, without going through the picker. */
  const rescan = useCallback(async () => {
    if (!scanPath || isScanning || isDeleting) return;
    setLastReport(null);
    await stopGate.settled();
    setStopRequested(false);
    scanTools(scanPath);
    await runCleanupScans(scanPath, scanNodeModules, scanMergedWorktrees);
    setListBuiltAt(Date.now());
    refreshTray();
  }, [isDeleting, isScanning, scanMergedWorktrees, scanNodeModules, scanPath, scanTools, stopGate]);

  // The window list is a snapshot from the last scan; the menu bar recounts every fifteen
  // minutes. When both describe the same folder and disagree, the list is the one that aged.
  const windowCount = countRemovableWorktrees(mergedWorktrees.worktrees, blockedWorktrees);
  const trayMismatch = detectTrayMismatch({
    stats: trayStats?.stats ?? null,
    statsReceivedAt: trayStats?.receivedAt ?? 0,
    listBuiltAt,
    scanPath,
    windowCount,
    isBusy: isScanning || isDeleting,
    // A stopped scan left the list empty on purpose; comparing it with the menu bar says nothing.
    scanFailed: mergedWorktrees.scanFailed || mergedWorktrees.wasStopped,
  });

  const deleteSelected = useCallback(async (uvOverride: UvOverride | null) => {
    if (summary.totalCount === 0 || deletionInProgress.current || !canDelete) return;

    const nodeModulePaths = nodeModules.folders
      .filter((folder) => nodeModules.selectedPaths.has(folder.path))
      .map((folder) => folder.path);
    const buildArtifactPaths = buildArtifacts.targets
      .filter((target) => buildArtifacts.selectedPaths.has(target.path))
      .map((target) => target.path);
    const selectedWorktrees = mergedWorktrees.worktrees.filter((worktree) => (
      mergedWorktrees.selectedPaths.has(worktree.path)
    ));
    const requested = {
      nodeModules: nodeModulePaths.length,
      buildArtifacts: buildArtifactPaths.length,
      worktrees: selectedWorktrees.length,
      caches: selectedCaches.length,
    };

    deletionInProgress.current = true;
    const toolLabels = selectedTools.map(item => item.label + (item.path ? ' · ' + item.path : ''));
    const tracker = createRemovalProgress({
      tools: toolLabels,
      node: nodeModulePaths,
      build: buildArtifactPaths,
      worktrees: selectedWorktrees.map((worktree) => worktree.path),
      caches: selectedCaches.map((target) => target.path),
    });
    setRemovalProgress(tracker);
    setLastReport(null);

    try {
      const messages: string[] = [];
      if (baseSummary.totalCount > 0) {
        const report = await runUnifiedCleanup(
          async () => {
            let deletion: NodeModulesDeletion = { results: [], deletedFolders: [] };
            let artifactDeletion: BuildArtifactDeletion = { results: [], deletedArtifacts: [] };
            let worktreeResults: WorktreeDeleteResult[] = [];
            await runCleanupDeletion(
              // Folders inside a selected worktree go first, so its size can be adjusted.
              () => Promise.all([
                deleteNodeModules(nodeModulePaths, tracker),
                deleteBuildArtifacts(buildArtifactPaths, tracker),
              ]),
              ([nodeModulesResult, artifactResult]) => {
                deletion = nodeModulesResult;
                artifactDeletion = artifactResult;
              },
              () => deleteMergedWorktrees(
                selectedWorktrees,
                [...deletion.deletedFolders, ...artifactDeletion.deletedArtifacts],
                tracker,
              ),
              (results) => {
                worktreeResults = results;
                const removedWorktreePaths = results
                  .filter((result) => result.success)
                  .map((result) => result.path);
                reconcileNodeModules(deletion.deletedFolders, removedWorktreePaths);
                reconcileBuildArtifacts(removedWorktreePaths);
              },
            );
            return {
              nodeModules: countOutcome(requested.nodeModules, deletion.results),
              buildArtifacts: countOutcome(requested.buildArtifacts, artifactDeletion.results),
              worktrees: countOutcome(requested.worktrees, worktreeResults),
            };
          },
          async () => countOutcome(requested.caches, await cleanCaches(tracker, uvOverride)),
          requested,
        );
        messages.push(...formatCleanupReport(report, formatSize));
      }
      const failures: string[] = [];
      let completed = 0;
      // Tools can share locks and downloads. Run one command at a time,
      // with the same backend identity and protection checks as the preview.
      for (const [index, item] of selectedTools.entries()) {
        const path = toolLabels[index];
        tracker.update('tools', { path, stage: 'removing' });
        try {
          await invoke('tool_action', { group: item.group, id: item.id, project: scanPath, preview: false });
          tracker.update('tools', { path, stage: 'succeeded' });
          completed++;
        } catch (error) {
          tracker.update('tools', { path, stage: 'failed' });
          failures.push(`${item.label}: ${error}`);
        }
      }
      if (selectedTools.length) {
        clearTools();
        for (const group of new Set(selectedTools.map(item => item.group))) refreshTools(group);
        messages.push(`Developer tools · ${completed} completed · ${failures.length} failed`);
      }
      setToolErrors(failures);
      setLastReport(messages);
    } finally {
      deletionInProgress.current = false;
      setRemovalProgress(null);
      setListBuiltAt(Date.now());
      setFoldersListedAt(Date.now());
      // The menu bar counts are now stale by definition.
      refreshTray();
    }
  }, [
    canDelete,
    cleanCaches,
    deleteMergedWorktrees,
    deleteNodeModules,
    deleteBuildArtifacts,
    mergedWorktrees.selectedPaths,
    mergedWorktrees.worktrees,
    nodeModules.folders,
    nodeModules.selectedPaths,
    reconcileNodeModules,
    reconcileBuildArtifacts,
    buildArtifacts.selectedPaths,
    buildArtifacts.targets,
    selectedCaches,
    summary.totalCount, baseSummary.totalCount, selectedTools, scanPath, clearTools, refreshTools,
  ]);

  const clearError = useCallback(() => {
    setToolErrors([]);
    setPickerError(null);
    clearNodeModulesError();
    clearBuildArtifactsError();
    clearMergedWorktreesError();
    clearCachesError();
  }, [clearCachesError, clearMergedWorktreesError, clearNodeModulesError, clearBuildArtifactsError]);

  // Every source is shown: one category's failure must not hide another's.
  const errors = [...toolErrors, pickerError, nodeModules.error, buildArtifacts.error, mergedWorktrees.error, cachesError]
    .filter((message): message is string => Boolean(message));

  return {
    tools, conflict,
    nodeModules,
    buildArtifacts,
    mergedWorktrees,
    scanPath,
    isScanning,
    isScanningFolders,
    isScanningWorktrees,
    isScanningCaches,
    isDeleting,
    removalProgress,
    quick,
    setQuick,
    canDelete,
    summary,
    totals,
    totalsAreEstimate,
    suggestions,
    applySuggestion,
    clearSelection,
    folderScanTiming,
    stopScan,
    isStopping,
    scanStopped,
    folderListState,
    worktreeListState,
    listBuiltAt,
    foldersListedAt,
    selectedWorktreesNeedingConsent,
    trayMismatch,
    removableWorktreeCount: windowCount,
    errors,
    lastReport,
    scan,
    rescan,
    deleteSelected,
    clearError,
    clearReport: () => setLastReport(null),
  };
}
