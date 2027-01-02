import assert from "node:assert/strict";
import test from "node:test";
import { resetCountdown } from "../src/lib/usageTime.ts";
import { shownWindows } from "../src/lib/trayWindows.ts";
import { quotaWindows } from "../src/lib/quotaWindows.ts";
import { quotaSegments } from "../src/lib/quotaSegments.ts";
import type { UsageInfo } from "../src/types";

test("a monthly limit keeps its period in either position or as an explicit window", () => {
  const expected = [{ label: "Monthly", used: 12, resetAt: 123, windowMinutes: 43200, isLongWindow: true }];
  for (const slot of ["primary", "secondary"]) {
    const usage = {
      [slot + "_used_percent"]: 12, [slot + "_window_minutes"]: 43200, [slot + "_resets_at"]: 123,
    } as unknown as UsageInfo;
    assert.deepEqual(shownWindows(usage), expected);
  }
  assert.deepEqual(shownWindows({
    windows: [{ id: "monthly", label: "Monthly", window_minutes: null, used_percent: 12, resets_at: 123 }],
  } as UsageInfo), [{ ...expected[0], windowMinutes: null }]);
});

test("a repeated monthly window supplies missing reset data without a second bar", () => {
  const usage = {
    primary_used_percent: 0, primary_window_minutes: 28 * 1440, primary_resets_at: null,
    windows: [{ id: "MONTHLY", label: "30d", used_percent: 0, resets_at: 123, window_minutes: null }],
  } as UsageInfo;
  assert.deepEqual(shownWindows(usage), [
    { label: "Monthly", used: 0, resetAt: 123, windowMinutes: 28 * 1440, isLongWindow: true },
  ]);
  assert.deepEqual(shownWindows({ ...usage, primary_used_percent: NaN, windows: [] }), []);
  assert.deepEqual(shownWindows({ ...usage, error: "unavailable" }), []);
});

test("standard Claude windows are not repeated alongside model limits", () => {
  const result = shownWindows({
    primary_used_percent: 1, secondary_used_percent: 2,
    windows: [
      { id: "five_hour", label: "5h limit", used_percent: 1, window_minutes: 300 },
      { id: "seven_day", label: "7d limit", used_percent: 2, window_minutes: 10080 },
      { id: "seven_day_opus", label: "7d Opus", used_percent: 3, window_minutes: 10080 },
    ],
  } as UsageInfo);
  assert.deepEqual(result.map(row => row.label), ["Session", "Weekly", "7d Opus"]);
});

test("a legacy reset time fills an explicit five-hour reading in cards and the tray", () => {
  const now = 100_000;
  const resetsAt = now + 225 * 60;
  const usage = {
    primary_used_percent: 40, primary_resets_at: resetsAt, primary_window_minutes: 300,
    windows: [
      { id: "Gemini-5h", label: "Gemini (5h)", used_percent: 40, window_minutes: null, resets_at: null },
      { id: "Claude & GPT-5h", label: "Claude & GPT (5h)", used_percent: 40, window_minutes: null, resets_at: null },
    ],
  } as UsageInfo;
  assert.deepEqual(quotaWindows(usage).map(window => window.id), ["Gemini-5h", "Claude & GPT-5h"]);
  const [gemini, partner] = shownWindows(usage);
  assert.equal(gemini.windowMinutes, 300);
  assert.equal(gemini.resetAt, resetsAt);
  assert.equal(partner.windowMinutes, 300);
  assert.equal(partner.resetAt, null);
  assert.deepEqual(quotaSegments(gemini.used, gemini.resetAt, gemini.windowMinutes, now), {
    remaining: 60, awaitingReset: 30, elapsed: 10,
  });
  usage.windows![0].used_percent = 50;
  assert.equal(shownWindows(usage)[0].resetAt, null);
});

test("a five-hour reset provided only in the explicit window survives tray deduplication", () => {
  const result = shownWindows({
    primary_used_percent: 40,
    windows: [{ id: "five_hour", label: "5h limit", used_percent: 40, window_minutes: null, resets_at: 23456 }],
  } as UsageInfo);
  assert.deepEqual(result, [{ label: "Session", used: 40, resetAt: 23456, windowMinutes: 300, isLongWindow: false }]);
});

test("account cards keep a legacy five-hour window alongside explicit weekly data", () => {
  const result = quotaWindows({
    primary_used_percent: 40,
    primary_resets_at: 12345,
    windows: [{ id: "seven_day", label: "Weekly", used_percent: 10, window_minutes: 10080, resets_at: 34567 }],
  } as UsageInfo);
  assert.deepEqual(result.map(window => [window.window_minutes, window.resets_at]), [[300, 12345], [10080, 34567]]);
});

test("tray and account cards distinguish a due reset from a countdown", () => {
  const now = 100_000;
  assert.equal(resetCountdown(null, now), null);
  assert.equal(resetCountdown(now - 1, now), "Resets now");
  assert.equal(resetCountdown(now, now), "Resets now");
  assert.equal(resetCountdown(now + 59, now), "Resets in 59s");
  assert.equal(resetCountdown(now + 60, now), "Resets in 1m");
  assert.equal(resetCountdown(now + 3900, now), "Resets in 1h 5m");
  assert.equal(resetCountdown(now + 90000, now), "Resets in 1d 1h");
});
