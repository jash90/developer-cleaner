import assert from "node:assert/strict";
import test from "node:test";

import { toolApproval } from "./toolChecks.ts";

const pods = { id: "pods", preview: "pod cache list" };
const rust = { id: "rust", preview: null };

test("a successful preview approves its tool without a tick", () => {
  const checks = new Map([["pods", { status: "ok", output: "" }]]);
  const result = toolApproval([pods], checks, false);
  assert.deepEqual([...result.approved], ["pods"]);
  assert.equal(result.pending, 0);
});

test("unfinished and failed previews keep the tool pending", () => {
  for (const check of [undefined, { status: "failed", output: "boom" }]) {
    const checks = new Map(check ? [["pods", check]] : []);
    assert.equal(toolApproval([pods], checks, true).pending, 1);
  }
  assert.equal(toolApproval([pods], new Map(), false).checking, 1);
  assert.equal(toolApproval([pods], new Map([["pods", { status: "failed", output: "" }]]), false).checking, 0);
});

test("tools without a preview share one scope acknowledgement", () => {
  assert.equal(toolApproval([rust, { id: "sim", preview: null }], new Map(), false).pending, 2);
  const result = toolApproval([rust, { id: "sim", preview: null }], new Map(), true);
  assert.equal(result.pending, 0);
  assert.equal(result.unchecked, 2);
});
