import test from 'node:test';
import assert from 'node:assert/strict';
import { createRemovalProgress } from './removalProgress.ts';

function start() {
  return createRemovalProgress({
    node: ['/shared', '/other'], build: [], worktrees: ['/repo'], caches: ['/shared'],
  });
}

test('concurrent cleanup keeps separate categories, queued targets and a fixed denominator', () => {
  const run = start();
  run.update('node', { path: '/shared', stage: 'checking' });
  run.update('caches', { path: '/shared', stage: 'pruning' });
  run.update('node', { path: '/shared', stage: 'removing' });
  assert.equal(run.getSnapshot().total, 4);
  assert.deepEqual(run.getSnapshot().active.map(row => row.stage), ['removing', 'pruning']);
  run.update('node', { path: '/other', stage: 'failed' });
  run.update('node', { path: '/shared', stage: 'succeeded' });
  run.update('node', { path: '/shared', stage: 'succeeded' });
  const result = run.getSnapshot();
  assert.equal(result.failed, 1);
  assert.equal(result.succeeded, 1);
  assert.deepEqual(result.active.map(row => row.category), ['caches']);
});

test('batch response settles missing events and overrides unconfirmed results', () => {
  const run = start();
  run.update('node', { path: '/other', stage: 'succeeded' });
  run.finish('node', [{ path: '/shared', success: true }]);
  run.update('node', { path: '/other', stage: 'removing' });
  run.update('caches', { path: '/shared', stage: 'pruning' });
  run.finish('caches', []);
  run.finish('worktrees', [{ path: '/repo', success: true }]);
  const result = run.getSnapshot();
  assert.equal(result.failed, 2);
  assert.equal(result.succeeded, 2);
  assert.equal(result.active.length, 0);
});

test('progress subscriptions end on unmount and do not mix cleanup runs', () => {
  const first = start();
  const next = start();
  let published = 0;
  const unsubscribe = first.subscribe(() => published++);
  first.update('node', { path: '/shared', stage: 'measuring' });
  unsubscribe();
  first.update('node', { path: '/shared', stage: 'succeeded' });
  assert.equal(published, 1);
  assert.equal(next.getSnapshot().succeeded, 0);
});
