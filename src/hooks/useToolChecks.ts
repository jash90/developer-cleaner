import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { ToolTarget } from './useToolInventory';
import type { ToolCheck } from '../utils/toolChecks';

/**
 * Runs every selected tool's read-only preview as soon as the review opens, one at a time:
 * the backend accepts a single tool operation at once. Nothing here changes anything on disk.
 */
export function useToolChecks(tools: ToolTarget[], project: string | null) {
  const [checks, setChecks] = useState<Map<string, ToolCheck>>(new Map());
  const inFlight = useRef<string | null>(null);
  const mounted = useRef(true);
  const next = tools.find((tool) => tool.preview && !checks.has(tool.id));

  // Set again on mount: StrictMode unmounts and remounts once in development.
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!next || inFlight.current) return;
    const id = next.id;
    inFlight.current = id;
    const settle = (check: ToolCheck) => {
      inFlight.current = null;
      if (mounted.current) setChecks((current) => new Map(current).set(id, check));
    };
    invoke<string>('tool_action', { group: next.group, id, project, preview: true })
      .then((output) => settle({ status: 'ok', output: output.trim() || 'Preview complete.' }))
      .catch((error) => settle({ status: 'failed', output: String(error) }));
  }, [next, project]);

  const retry = useCallback((id: string) => {
    setChecks((current) => {
      const copy = new Map(current);
      copy.delete(id);
      return copy;
    });
  }, []);

  // Checks run in list order, so the first tool without a result is the one being checked.
  return { checks, retry, checkingId: next?.id ?? null };
}
