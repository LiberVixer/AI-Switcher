import assert from "node:assert/strict";
import test from "node:test";
import { describeAntigravityWarmup, nextAntigravityProfile } from "../src/lib/antigravity.ts";
import type { AntigravityQuota } from "../src/types/index.ts";

test("a warm-up names every group and only claims what happened", () => {
  const quota = { email: null, read_at: 0, windows: [] };
  const opened = { group: "Gemini", outcome: "started", detail: null } as const;
  const skipped = { group: "Claude & GPT", outcome: "skipped", detail: "no weekly quota is left" } as const;

  assert.match(describeAntigravityWarmup({ quota, groups: [] }).message, /Nothing was sent/);
  assert.deepEqual(describeAntigravityWarmup({ quota, groups: [opened] }), {
    message: "Antigravity: Gemini: 5h window started",
    isProblem: false,
  });
  assert.deepEqual(describeAntigravityWarmup({ quota, groups: [opened, skipped] }), {
    message: "Antigravity: Gemini: 5h window started. Claude & GPT: nothing sent (no weekly quota is left)",
    isProblem: true,
  });
});

test("auto-switch considers only another recently confirmed Gemini profile", () => {
  const now = 5_000;
  const quota = (email: string, used: number, at = now - 60, resets = now + 600): AntigravityQuota => ({
    email,
    read_at: at,
    windows: ["5h", "Weekly"].map(label => ({
      id: `Gemini-${label}`, label, used_percent: used, resets_at: resets, window_minutes: null,
    })),
  });
  const names = ["first", "active", "same", "old", "reset", "available"];
  const seen = new Map([
    ["first", quota("a@example.com", 20)],
    ["active", quota("b@example.com", 100)],
    ["same", quota("b@example.com", 20)],
    ["old", quota("c@example.com", 20, now - 1801)],
    ["reset", quota("d@example.com", 20, now - 60, now - 1)],
    ["available", quota("e@example.com", 40)],
  ]);
  assert.equal(nextAntigravityProfile(names, ["active"], seen, now), "available");
  assert.equal(nextAntigravityProfile(names, ["active"], seen, now, { available: now }), "first");
  assert.equal(nextAntigravityProfile(names, ["active"], seen, now, { available: now, first: now }), undefined);
  seen.delete("available");
  assert.equal(nextAntigravityProfile(names, ["active"], seen, now), "first");
  seen.set("active", quota("b@example.com", 40));
  assert.equal(nextAntigravityProfile(names, ["active"], seen, now), undefined);
});
