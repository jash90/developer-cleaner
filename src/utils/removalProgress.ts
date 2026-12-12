import type { CategoryId } from './categories';

export type RemovalStage = 'checking' | 'measuring' | 'removing' | 'pruning'
  | 'truncating' | 'verifying' | 'succeeded' | 'failed';

export interface RemovalUpdate {
  path: string;
  stage: RemovalStage;
}

interface RemovalItem extends RemovalUpdate {
  category: CategoryId;
}

// Each cleanup owns its own store. Only the progress panel subscribes, so a busy
// batch never needs to re-render the full scan results for each filesystem event.
export function createRemovalProgress(paths: Record<CategoryId, string[]>) {
  const startedAt = Date.now();
  const total = Object.values(paths).reduce((sum, items) => sum + items.length, 0);
  const active = new Map<string, RemovalItem>();
  const completed = new Map<string, boolean>();
  const listeners = new Set<() => void>();
  let succeeded = 0;

  function complete(key: string, success: boolean) {
    active.delete(key);
    if (completed.get(key)) succeeded--;
    completed.set(key, success);
    if (success) succeeded++;
  }

  // Copy only in-flight rows, not every completed target on each message.
  function snapshot() {
    return {
      active: [...active.values()],
      startedAt,
      total,
      succeeded,
      failed: completed.size - succeeded,
    };
  }

  let current = snapshot();
  function publish() {
    current = snapshot();
    listeners.forEach((notify) => notify());
  }

  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    getSnapshot: () => current,
    update(category: CategoryId, { path, stage }: RemovalUpdate) {
      const key = category + ':' + path;
      if (completed.has(key) || active.get(key)?.stage === stage) return;
      if (stage === 'succeeded' || stage === 'failed') {
        complete(key, stage === 'succeeded');
      } else {
        active.set(key, { category, path, stage });
      }
      publish();
    },
    // The returned batch is authoritative even when the channel closes early,
    // a message arrives late, or the invoke rejects while other batches run.
    finish(category: CategoryId, results: { path: string; success: boolean }[]) {
      const successes = new Set(results.filter((item) => item.success).map((item) => item.path));
      for (const path of paths[category]) {
        complete(category + ':' + path, successes.has(path));
      }
      publish();
    },
  };
}

export type RemovalProgress = ReturnType<typeof createRemovalProgress>;
