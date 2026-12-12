import { Channel, invoke } from '@tauri-apps/api/core';
import type { CategoryId } from '../utils/categories';
import type { RemovalProgress, RemovalUpdate } from '../utils/removalProgress';

export async function invokeRemoval<T extends { path: string; success: boolean }>(
  command: string,
  args: Record<string, unknown>,
  category: CategoryId,
  tracker: RemovalProgress,
): Promise<T[]> {
  const progress = new Channel<RemovalUpdate>((update) => tracker.update(category, update));
  let results: T[] = [];
  try {
    results = await invoke<T[]>(command, { ...args, progress });
    return results;
  } finally {
    tracker.finish(category, results);
  }
}
