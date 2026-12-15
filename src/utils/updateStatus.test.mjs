import assert from "node:assert/strict";
import test from "node:test";

import { canRestartForUpdate, describeUpdateStatus, statusAfterFailedCheck } from "./updateStatus.ts";

test("the restart waits for a running scan or removal", () => {
  const ready = { kind: "ready", version: "1.11.0" };
  assert.equal(canRestartForUpdate(ready, false), true);
  assert.equal(canRestartForUpdate(ready, true), false);
  assert.equal(canRestartForUpdate({ kind: "downloading", version: "1.11.0", downloaded: 1, total: 2 }, false), false);
});

test("a background check that fails stays quiet; a manual one explains", () => {
  const checking = { kind: "checking" };
  assert.deepEqual(statusAfterFailedCheck(checking, new Error("404"), false), { kind: "idle" });
  const downloading = { kind: "downloading", version: "1.12.0", downloaded: 10, total: 100 };
  assert.deepEqual(statusAfterFailedCheck(downloading, new Error("offline"), false), { kind: "idle" });
  const ready = { kind: "ready", version: "1.11.0" };
  assert.equal(statusAfterFailedCheck(ready, new Error("offline"), false), ready);
  assert.deepEqual(statusAfterFailedCheck(checking, new Error("offline"), true), {
    kind: "error",
    message: "Could not check for updates: offline",
  });
});

test("download progress is shown as a whole percentage", () => {
  assert.equal(
    describeUpdateStatus({ kind: "downloading", version: "1.11.0", downloaded: 512, total: 1024 }),
    "Downloading 1.11.0… 50%",
  );
  assert.equal(describeUpdateStatus({ kind: "downloading", version: "1.11.0", downloaded: 5, total: null }), "Downloading 1.11.0…");
  assert.equal(describeUpdateStatus({ kind: "idle" }), null);
});
