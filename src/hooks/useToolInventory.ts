import { invoke } from '@tauri-apps/api/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export const toolGroups = {
  apple: 'Xcode & CocoaPods',
  devices: 'Simulator',
  android: 'Android & Gradle',
  rust: 'Rust',
  packages: 'Python, ML & NuGet',
  system: 'Local tools',
  projects: 'Project tools',
};

export type Group = keyof typeof toolGroups;
export type ToolItem = {
  id: string;
  label: string;
  path: string;
  bytes: number | null;
  note: string;
  preview: string | null;
  action: string | null;
};

export type ToolTarget = ToolItem & { group: Group };

type Result = { items: ToolItem[]; error?: string };
type Snapshot = Partial<Record<Group, Result>>;
export const groups = Object.keys(toolGroups) as Group[];

// Android and Rust share a project configuration walk. Keep the two
// most expensive batches separate and cap the number of concurrent jobs.
const batches: Group[][] = [['projects'], ['packages'], ['apple'], ['system'], ['android', 'rust'], ['devices']];

export function useToolInventory() {
  const [results, setResults] = useState<Snapshot>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const clear = useCallback(() => setSelectedIds(new Set()), []);
  const [projectScan, setProjectScan] = useState(false);
  const generation = useRef(0);
  const scope = useRef<string | null>(null);
  const queue = useRef<Group[][]>([]);
  const running = useRef(0);

  const drain = useCallback(function drain() {
    while (running.current < 2 && queue.current.length) {
      const batch = queue.current.shift()!;
      const ticket = generation.current;
      running.current++;
      void invoke<Record<Group, ToolItem[]>>('tool_inventory', {
        groups: batch, project: scope.current,
      }).then(data => {
        if (ticket !== generation.current) return;
        const updated: Snapshot = {};
        for (const key of batch) updated[key] = { items: data[key] };
        setResults(prev => ({ ...prev, ...updated }));
      }).catch(error => {
        if (ticket !== generation.current) return;
        const failed: Snapshot = {};
        for (const key of batch) failed[key] = { items: [], error: String(error) };
        setResults(prev => ({ ...prev, ...failed }));
      }).finally(() => {
        running.current--;
        drain();
      });
    }
  }, []);

  const scan = useCallback((project: string | null) => {
    generation.current++;
    clear();
    setProjectScan(project !== null);
    scope.current = project;
    setResults({});
    queue.current = [...batches];
    drain();
  }, [drain, clear]);

  const refresh = useCallback((key: Group) => {
    setProjectScan(false);
    setResults(prev => ({ ...prev, [key]: undefined }));
    queue.current.unshift([key]);
    drain();
  }, [drain]);

  const invalidate = useCallback(() => {
    generation.current++;
    queue.current = [];
  }, []);

  const stop = useCallback(() => {
    invalidate();
    setResults(prev => {
      const next = { ...prev };
      for (const key of groups) next[key] ??= { items: [], error: 'Scan stopped' };
      return next;
    });
  }, [invalidate]);

  useEffect(() => {
    const timer = setTimeout(() => scan(null), 0);
    return () => {
      clearTimeout(timer);
      invalidate();
    };
  }, [scan, invalidate]);

  const rows = useMemo(() => groups.flatMap(group => (results[group]?.items ?? []).map(item => ({ ...item, group })))
    .sort((a, b) => Number(!!b.action) - Number(!!a.action) || (b.bytes ?? 0) - (a.bytes ?? 0)), [results]);
  const selected = useMemo(() => rows.filter(row => row.action && selectedIds.has(row.id)), [rows, selectedIds]);
  const toggle = useCallback((id: string) => {
    if (!rows.some(row => row.id === id && row.action)) return;
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, [rows]);

  const pending = groups.filter(key => !results[key]).length;
  return {
    results, rows, scan, refresh, stop, selected, selectedIds, toggle, clear,
    pending, scanningProject: projectScan && pending > 0,
    errors: groups.filter(key => results[key]?.error),
    actionable: rows.filter(row => row.action),
  };
}

export type ToolInventory = ReturnType<typeof useToolInventory>;
