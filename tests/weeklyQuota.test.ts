import assert from "node:assert/strict";
import test from "node:test";
import { codexWeeklyReading, summarizeWeeklyQuota } from "../src/lib/weeklyQuota.ts";
import type { UsageInfo } from "../src/types/index.ts";

const DAY = 86_400;
const NOW = 1_800_000_000;

const usage: UsageInfo = {
  account_id: "example",
  plan_type: null,
  primary_used_percent: 95,
  primary_window_minutes: 300,
  primary_resets_at: NOW + 100,
  secondary_used_percent: 40,
  secondary_window_minutes: 10_080,
  secondary_resets_at: NOW + 2 * DAY,
  has_credits: null,
  unlimited_credits: null,
  credits_balance: null,
  error: null,
};

test("Codex uses the weekly reading independently of the session limit", () => {
  const expected = { used_percent: 40, resets_at: NOW + 2 * DAY };
  assert.deepEqual(codexWeeklyReading(usage), expected);
  assert.deepEqual(codexWeeklyReading({ ...usage, secondary_window_minutes: null }), expected);
  assert.deepEqual(codexWeeklyReading({
    ...usage,
    primary_window_minutes: 10_080,
    primary_used_percent: 40,
    primary_resets_at: NOW + 2 * DAY,
    secondary_window_minutes: 300,
  }), expected);
  assert.equal(codexWeeklyReading({ ...usage, secondary_window_minutes: 43_200 }), undefined);
  assert.equal(codexWeeklyReading({ ...usage, error: "Usage unavailable" }), undefined);
});

test("weekly quota gives each account the same weight and splits only the spent part", () => {
  const quota = summarizeWeeklyQuota([
    { used_percent: 10, resets_at: NOW + 4 * DAY },
    { used_percent: 70, resets_at: NOW + 2 * DAY },
  ], NOW);
  assert.ok(quota);
  assert.equal(quota.accounts, 2);
  assert.equal(quota.remaining, 60);
  assert.equal(quota.nextReset, NOW + 2 * DAY);
  assert.equal(quota.elapsed.toFixed(1), "28.6");
  assert.equal(quota.awaitingReset.toFixed(1), "11.4");
});

test("passed reset times preserve the measured quota and never outrank a future reset", () => {
  const readings = [
    { used_percent: 120, resets_at: NOW - 1 },
    { used_percent: 50, resets_at: NOW + DAY },
    { used_percent: null, resets_at: NOW + 100 },
    undefined,
  ];
  assert.equal(summarizeWeeklyQuota(readings, NOW)?.stale, 1);
  assert.equal(summarizeWeeklyQuota([{ ...readings[1]!, unverified: true }], NOW)?.stale, 1);
  assert.equal(summarizeWeeklyQuota(readings, NOW)?.nextReset, NOW + DAY);
  assert.deepEqual(summarizeWeeklyQuota(readings, NOW + DAY), {
    accounts: 2, stale: 2, remaining: 25, elapsed: 0, awaitingReset: 75, nextReset: null,
  });
  assert.equal(summarizeWeeklyQuota([{ used_percent: NaN, resets_at: NOW }], NOW), null);
});
