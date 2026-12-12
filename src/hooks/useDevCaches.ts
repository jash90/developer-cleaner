import { invokeRemoval } from './invokeRemoval';
import type { RemovalProgress } from '../utils/removalProgress';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { CacheCleanResult, CacheScanResult, CacheTarget } from '../types';
import {
  applyCacheCleanResults,
  cacheFailures,
  describeFailures,
} from '../utils/cleanupSummary';

/**
 * Shared developer caches — package manager stores, versioned runtimes, unrotated logs.
 *
 * Unlike the node_modules and worktree scans this one takes no path: the targets live at
 * fixed, well-known locations rather than inside whatever folder the user picked.
 */
export function useDevCaches() {
  const [targets, setTargets] = useState<CacheTarget[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isScanning, setIsScanning] = useState(false);
  const [isCleaning, setIsCleaning] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [lastCleanup, setLastCleanup] = useState<CacheCleanResult[]>([]);
  // Pruned by their own tool: still on disk with less inside, so the row stays, marked.
  const [prunedPaths, setPrunedPaths] = useState<Set<string>>(new Set());

  // Paths are unique per target; ids are not (several Gradle versions share one id).
  const keyOf = useCallback((target: CacheTarget) => target.path, []);

  const scan = useCallback(async () => {
    if (isScanning || isCleaning) return;

    setIsScanning(true);
    setError(null);
    setTargets([]);
    setSelectedIds(new Set());
    setWarnings([]);
    setLastCleanup([]);
    setPrunedPaths(new Set());

    try {
      const result = await invoke<CacheScanResult>('scan_for_dev_caches');
      setTargets(result.targets);
      setWarnings(result.warnings);
    } catch (err) {
      setError(`Cache scan failed: ${err}`);
    } finally {
      setIsScanning(false);
    }
  }, [isCleaning, isScanning]);

  const toggleSelection = useCallback((path: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  /** Select everything the backend marked `safe`, leaving `needs_review` to a deliberate click. */
  const selectSafe = useCallback(() => {
    setSelectedIds(new Set(
      targets.filter((target) => target.safety === 'safe').map(keyOf),
    ));
  }, [keyOf, targets]);

  const deselectAll = useCallback(() => setSelectedIds(new Set()), []);

  /** Tick or untick the given rows (e.g. the ones a filter shows), leaving the rest alone. */
  const setPathsSelected = useCallback((paths: string[], selected: boolean) => {
    const known = new Set(targets.map(keyOf));
    setSelectedIds((current) => {
      const next = new Set(current);
      paths.filter((path) => known.has(path))
        .forEach((path) => (selected ? next.add(path) : next.delete(path)));
      return next;
    });
  }, [keyOf, targets]);

  /** The cache step of the unified cleanup; returns what the backend reported per target. */
  const cleanSelected = useCallback(async (tracker: RemovalProgress, clearUvPath: string | null): Promise<CacheCleanResult[]> => {
    if (isCleaning || isScanning || selectedIds.size === 0) return [];

    const selected = targets.filter((target) => selectedIds.has(keyOf(target)));

    setIsCleaning(true);
    setError(null);

    try {
      const results = await invokeRemoval<CacheCleanResult>('clean_dev_caches', {
        targets: selected.map((target) => ({
          id: target.id,
          path: target.path,
          cleanup: target.id === 'uv-cache' && target.path === clearUvPath
            ? { type: 'external_command', program: 'uv', args: ['cache', 'clean'], display: 'uv cache clean' }
            : target.cleanup,
        })),
      }, 'caches', tracker);

      setLastCleanup(results);

      // Only entries that vanished or were emptied leave the list; a pruned directory is still
      // there, so its row stays, marked as pruned (its size is from before the prune).
      const { remaining, prunedPaths: pruned } = applyCacheCleanResults(targets, results);
      const cleared = results.find((result) => (
        result.success && result.id === 'uv-cache' && result.path === clearUvPath
      ));
      setTargets(remaining.filter((target) => target.path !== cleared?.path));
      setPrunedPaths((current) => {
        const next = new Set([...current, ...pruned]);
        if (cleared) next.delete(cleared.path);
        return next;
      });
      // Keep unsuccessful targets available for retry. Full clean needs fresh consent.
      setSelectedIds(new Set(results.filter((result) => !result.success).map((result) => result.path)));

      setError(describeFailures('cache target', cacheFailures(results)));
      return results;
    } catch (err) {
      setError(`Cache cleanup failed: ${err}`);
      return [];
    } finally {
      setIsCleaning(false);
    }
  }, [isCleaning, isScanning, keyOf, selectedIds, targets]);

  const clearError = useCallback(() => setError(null), []);

  // Caches live at fixed locations, so they are scanned at launch instead of waiting for a
  // click. The ref keeps StrictMode's second effect run from starting a second scan.
  const launchScanStarted = useRef(false);
  useEffect(() => {
    if (launchScanStarted.current) return;
    launchScanStarted.current = true;
    void scan();
  }, [scan]);

  const totalReclaimable = useMemo(
    () => targets.reduce((sum, target) => sum + target.reclaimable_size, 0),
    [targets],
  );

  const selectedReclaimable = useMemo(
    () => targets
      .filter((target) => selectedIds.has(keyOf(target)))
      .reduce((sum, target) => sum + target.reclaimable_size, 0),
    [keyOf, selectedIds, targets],
  );

  /**
   * Whether any selected target is handed to a tool's own prune, whose saving cannot be
   * known before it runs — so the total shown alongside is a floor, not a promise.
   */
  const selectionHasEstimate = useMemo(
    () => targets.some((target) => (
      selectedIds.has(keyOf(target)) && target.cleanup.type === 'external_command'
    )),
    [keyOf, selectedIds, targets],
  );

  const freedBytes = useMemo(
    () => lastCleanup.reduce((sum, result) => sum + result.removed_bytes, 0),
    [lastCleanup],
  );

  return {
    targets,
    selectedIds,
    isScanning,
    isCleaning,
    warnings,
    error,
    lastCleanup,
    prunedPaths,
    freedBytes,
    totalReclaimable,
    selectedReclaimable,
    selectionHasEstimate,
    scan,
    toggleSelection,
    selectSafe,
    deselectAll,
    setPathsSelected,
    cleanSelected,
    clearError,
  };
}
