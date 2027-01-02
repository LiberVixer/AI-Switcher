import assert from "node:assert/strict";
import test from "node:test";
import { quotaSegments } from "../src/lib/quotaSegments.ts";

const now = 1_800_000_000;

test("the elapsed segment grows to fill the spent share at the reset", () => {
  const resetsAt = now + 225 * 60;
  assert.deepEqual(quotaSegments(40, resetsAt, 300, now),
    { remaining: 60, awaitingReset: 30, elapsed: 10 });
  assert.deepEqual(quotaSegments(40, resetsAt, 300, now + 150 * 60),
    { remaining: 60, awaitingReset: 10, elapsed: 30 });
  assert.deepEqual(quotaSegments(40, resetsAt, 300, resetsAt),
    { remaining: 60, awaitingReset: 0, elapsed: 40 });
  assert.deepEqual(quotaSegments(0, null, 300, resetsAt),
    { remaining: 100, awaitingReset: 0, elapsed: 0 });
});

test("the reset fraction is clamped and missing timing never creates a blue segment", () => {
  assert.deepEqual(quotaSegments(40, now + 600 * 60, 300, now),
    { remaining: 60, awaitingReset: 40, elapsed: 0 });
  for (const [resetAt, period] of [[null, 300], [now + 30, null], [NaN, 300]]) {
    assert.deepEqual(quotaSegments(40, resetAt, period, now),
      { remaining: 60, awaitingReset: 40, elapsed: 0 });
  }
  assert.deepEqual(quotaSegments(40, now - 1, 300, now),
    { remaining: 60, awaitingReset: 0, elapsed: 40 });
});
