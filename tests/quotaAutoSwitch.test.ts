import assert from "node:assert/strict";
import test from "node:test";
import {
  checkQuotaAutoSwitch,
  quotaState,
  readAutoSwitchEnabled,
  runAutomaticDesktopSwitch,
} from "../src/lib/quotaAutoSwitch.ts";
import type { RecoveryProgress, RecoveryState } from "../src/lib/sessionRecovery.ts";
import type { AccountInfo, CodexProcessInfo, UsageInfo } from "../src/types/index.ts";
import { sortByCodexPriority, weeklyResetPriority } from "../src/lib/codexQuotaPriority.ts";

const account = (id: string, api = false) => ({ id, auth_mode: api ? "api_key" : "chat_g_p_t" } as AccountInfo);
const usage = (primary: number | null, secondary: number | null = 0, extra = {}) => ({
  primary_used_percent: primary, secondary_used_percent: secondary, error: null, ...extra,
} as UsageInfo);
const NOW = 1_800_000_000;
const HOUR = 3600;
const timed = (used: number, hours: number, primary = 0) => usage(primary, used, {
  secondary_window_minutes: 10_080, secondary_resets_at: NOW + hours * HOUR,
});

test("weekly badges change at 24 hours, 4h 30m and the reset", () => {
  assert.equal(weeklyResetPriority(timed(85, 24 + 1 / HOUR), NOW)?.tier, "normal");
  assert.equal(weeklyResetPriority(timed(85, 24), NOW)?.tier, "soon");
  assert.equal(weeklyResetPriority(timed(85, 4.5 + 1 / HOUR), NOW)?.tier, "soon");
  assert.equal(weeklyResetPriority(timed(85, 4.5), NOW)?.tier, "urgent");
  assert.equal(weeklyResetPriority(timed(85, 0), NOW), undefined);
  assert.equal(weeklyResetPriority(timed(100, 1), NOW), undefined);
  assert.equal(weeklyResetPriority(timed(85, 1, 100), NOW)?.tier, "urgent");
});

test("only confirmed exhausted quota triggers; unknown values and credits remain safe", () => {
  assert.equal(readAutoSwitchEnabled(), false);
  for (const value of [usage(100), usage(0, 100), usage(101)]) assert.equal(quotaState(value), "exhausted");
  for (const value of [usage(99.9), usage(0), usage(100, 100, { has_credits: true }), usage(100, 100, { unlimited_credits: true })]) assert.equal(quotaState(value), "available");
  for (const value of [usage(null, null), usage(NaN), usage(-1), usage(0, null, { secondary_window_minutes: 100 }), usage(100, 0, { error: "offline" })]) assert.equal(quotaState(value), "unknown");
});

test("quota that has reset cannot by itself trigger a switch", async () => {
  const past = { primary_resets_at: NOW - 1 };
  assert.equal(quotaState(usage(100, 0, past), NOW), "unknown");
  assert.equal(quotaState(usage(100, 100, past), NOW), "exhausted");
  const f = fixture({ quotas: { source: usage(100, 0, past) } });
  assert.equal((await f.run()).switched, false);
  assert.deepEqual(f.switched, []);
});

function fixture(options: {
  quotas?: Record<string, UsageInfo>;
  running?: boolean;
  desktopCount?: number;
  activeCount?: number;
  unsupported?: boolean;
  changed?: boolean;
  reset?: boolean;
  cancel?: boolean;
  cancelDuring?: string;
  signedOut?: boolean;
  fail?: boolean;
  idle?: boolean;
  verify?: Record<string, UsageInfo>;
} = {}) {
  const calls: string[] = [];
  const switched: string[] = [];
  let activeReads = 0;
  let sourceReads = 0;
  const readsByAccount = new Map<string, number>();
  let cancelled = !!options.cancel;
  const invoke = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
    calls.push(`${command}:${args?.accountId ?? ""}`);
    let value: unknown;
    if (command === options.cancelDuring) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      cancelled = true;
    }
    if (command === "get_live_active_account_info") value = options.signedOut ? null : account(options.changed && activeReads++ > 0 ? "other" : "source");
    else if (command === "list_accounts") value = [account("before"), account("source"), account("api", true), account("bad"), account("next")];
    else if (command === "get_usage") {
      const id = args!.accountId as string;
      const previousReads = readsByAccount.get(id) ?? 0;
      readsByAccount.set(id, previousReads + 1);
      if (id === "bad") throw new Error("Expired credentials");
      value = (previousReads > 0 ? options.verify?.[id] : undefined)
        ?? options.quotas?.[id] ?? (id === "source" ? usage(options.reset && sourceReads++ > 0 ? 0 : 100) : usage(0));
    } else if (command === "can_switch_codex_early") {
      value = options.idle ?? false;
    } else if (command === "get_codex_reopen_info") {
      const active = options.activeCount ?? (options.running ? 1 : 0);
      value = {
        supported: !options.unsupported,
        desktop_count: options.desktopCount ?? (options.unsupported ? 0 : active),
        active_count: active,
      };
    } else throw new Error(command);
    return value as T;
  };
  const run = () => checkQuotaAutoSwitch({ invoke, now: () => NOW, cancelled: () => cancelled, switchAccount: async (target, source, reopen, early) => {
    if (options.fail) throw new Error("Close failed");
    switched.push(`${source}->${target.id}:${reopen}${early ? ":early" : ""}`);
  } });
  return { run, calls, switched };
}

test("checks fresh quota, skips API keys and failures, and breaks exact ties in saved order", async () => {
  const f = fixture({ running: true });
  assert.equal((await f.run()).switched, true);
  assert.deepEqual(f.switched, ["source->next:true"]);
  assert.equal(f.calls.filter(c => c === "get_usage:source").length, 2);
  assert.equal(f.calls.filter(c => c === "get_usage:next").length, 2);
  assert.ok(!f.calls.includes("get_usage:api"));
});

test("the priority view starts with the same eligible account as auto-switch and can reverse direction", async () => {
  const quotas = { before: timed(85, 1), next: timed(10, 48) };
  const accounts = [
    { ...account("before"), usage: quotas.before },
    { ...account("source"), usage: usage(100) },
    { ...account("api", true), usage: timed(0, 0.5) },
    { ...account("bad"), usage: timed(10, 0.5, 100) },
    { ...account("next"), usage: quotas.next },
  ];
  assert.deepEqual(sortByCodexPriority(accounts, "source", NOW, false).map(({ id }) => id), ["before", "next", "api", "bad"]);
  assert.deepEqual(sortByCodexPriority(accounts, "source", NOW, true).map(({ id }) => id), ["next", "before", "api", "bad"]);
  const f = fixture({ quotas });
  assert.equal((await f.run()).switched, true);
  assert.deepEqual(f.switched, ["source->before:false"]);
});

test("skips exhausted accounts and switches without reopening when Codex is closed", async () => {
  const f = fixture({ quotas: { next: usage(0, 100) } });
  assert.equal((await f.run()).switched, true);
  assert.deepEqual(f.switched, ["source->before:false"]);
});

test("earliest urgent and soon resets outrank larger weekly reserves", async () => {
  for (const [before, next] of [[timed(85, 1), timed(10, 4)], [timed(85, 14), timed(10, 72)], [timed(85, 14), timed(10, 23)]]) {
    const f = fixture({ quotas: { before, next } });
    assert.equal((await f.run()).switched, true);
    assert.deepEqual(f.switched, ["source->before:false"]);
  }
});

test("uses more weekly quota for normal accounts and breaks equal urgent reset times by quota", async () => {
  for (const [before, next] of [[timed(10, 144), timed(85, 48)], [timed(10, 2), timed(85, 2)], [usage(0, 10), timed(85, 48)]]) {
    const f = fixture({ quotas: { before, next } });
    assert.equal((await f.run()).switched, true);
    assert.deepEqual(f.switched, ["source->before:false"]);
  }
});

test("rejects stale, incomplete and drained urgency candidates and re-ranks after verification", async () => {
  for (const before of [timed(10, -1), timed(10, 1, 100), usage(null, 5), usage(0, null)]) {
    const f = fixture({ quotas: { before, next: timed(90, 75) } });
    assert.equal((await f.run()).switched, true);
    assert.deepEqual(f.switched, ["source->next:false"]);
  }
  for (const before of [timed(100, 1), timed(10, 72), timed(10, 3)]) {
    const f = fixture({ quotas: { before: timed(70, 1), next: timed(70, 2) }, verify: { before } });
    assert.equal((await f.run()).switched, true);
    assert.deepEqual(f.switched, ["source->next:false"]);
  }
});

test("switches early only to a usable urgent account with an earlier reset and confirmed idle Codex", async () => {
  for (const quotas of [
    { source: timed(10, 48), before: timed(85, 1) },
    { source: timed(10, 3), before: timed(85, 1) },
  ]) {
    const idle = fixture({ quotas, idle: true, running: true });
    assert.equal((await idle.run()).switched, true);
    assert.deepEqual(idle.switched, ["source->before:true:early"]);
    const busy = fixture({ quotas, running: true });
    assert.match((await busy.run()).message, /Waiting for Codex to finish/);
    assert.deepEqual(busy.switched, []);
  }
  for (const quotas of [
    { source: timed(10, 48), before: timed(40, 5) },
    { source: timed(10, 2), before: timed(5, 2) },
    { source: timed(10, 2), before: timed(5, 3) },
    { source: timed(10, 48), before: timed(5, 1, 100) },
  ]) {
    const idle = fixture({ quotas, idle: true });
    assert.equal((await idle.run()).switched, false);
    assert.deepEqual(idle.switched, []);
  }
});

test("no capacity, unknown quota, source changes, resets, disabling and unsupported desktops never switch", async () => {
  for (const options of [
    { quotas: { next: usage(100), before: usage(null, null) } },
    { quotas: { source: usage(null, null) } },
    { quotas: { source: usage(99.9) } },
    { changed: true }, { reset: true }, { cancel: true }, { running: true, unsupported: true },
    { signedOut: true }, { running: true, cancelDuring: "get_codex_reopen_info" },
  ]) {
    const f = fixture(options);
    assert.equal((await f.run()).switched, false);
    assert.deepEqual(f.switched, []);
  }
});

test("mixed desktop and terminal CLI sessions pause automatic switching", async () => {
  for (const options of [
    { desktopCount: 1, activeCount: 2 },
    { desktopCount: 0, activeCount: 1 },
  ]) {
    const f = fixture(options);
    const outcome = await f.run();
    assert.equal(outcome.switched, false);
    assert.match(outcome.message, /cannot be reopened automatically/);
    assert.deepEqual(f.switched, []);
  }

  const allDesktops = fixture({ desktopCount: 2, activeCount: 2 });
  assert.equal((await allDesktops.run()).switched, true);
  assert.deepEqual(allDesktops.switched, ["source->next:true"]);
});

test("switch failures propagate to pause automatic retries rather than report success", async () => {
  const f = fixture({ fail: true });
  await assert.rejects(f.run(), /Close failed/);
  assert.deepEqual(f.switched, []);
});

async function failingRun(options: {
  closeUnverified?: boolean;
  switchFails?: boolean;
  reopenFails?: boolean;
  disableDuringPrepare?: boolean;
  disableDuringClose?: boolean;
  noRecovery?: boolean;
  trayChoice?: boolean;
}) {
  const events: string[] = [];
  const toasts: string[] = [];
  let enabled = true;
  let active = "source";
  const error = await runAutomaticDesktopSwitch({
    accountId: "next",
    sourceId: "source",
    forceClose: true,
    autoResumeSessions: !options.noRecovery,
    isAutoSwitchEnabled: () => enabled,
    invoke: async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
      events.push(command);
      if (command === "get_live_active_account_info") return account(active) as T;
      if (command === "prepare_codex_session_recovery") {
        if (options.disableDuringPrepare) enabled = false;
        return 1 as T;
      }
      if (command === "reopen_closed_codex_desktop") {
        assert.equal(args?.token, "reopen-1");
        assert.equal(args?.keepMinimized, false);
        assert.equal(args?.recoverGoals, options.switchFails || options.closeUnverified || options.disableDuringClose ? undefined : true);
        if (options.reopenFails) throw new Error("launch failed");
        if (options.trayChoice) active = "tray-choice";
      }
      return undefined as T;
    },
    closeProcesses: async () => {
      events.push("close");
      if (options.disableDuringClose) enabled = false;
      const processInfo = { count: 0, background_count: 0, can_switch: true, pids: [] } as CodexProcessInfo;
      return { processInfo: options.closeUnverified ? null : processInfo, reopenToken: "reopen-1" };
    },
    switchAccount: async (id) => {
      events.push("switch");
      if (options.switchFails) throw new Error("token refresh failed");
      active = id;
    },
    onRecoveryStateChange: () => { events.push("state"); },
    showToast: (message) => { toasts.push(message); },
    formatError: (err) => (err as Error).message,
  }).then(() => assert.fail("must reject"), (err) => err as Error);
  assert.equal(toasts.at(-1), `Auto-switch paused: ${error.message}`);
  assert.equal(events.filter((event) => event === "cancel_codex_session_recovery").length, options.noRecovery ? 0 : 1);
  assert.ok(!events.includes("resume_codex_session_recovery"));
  return { events, message: error.message };
}

test("a failed helper exit remains visible after recovery cleanup without retrying reopen", async () => {
  const { events, message } = await failingRun({ reopenFails: true });
  assert.equal(message, "launch failed");
  assert.equal(events.filter((event) => event === "reopen_closed_codex_desktop").length, 1);
});

test("failures after closing reopen the desktop once and never claim which account is active", async () => {
  const failed = await failingRun({ switchFails: true });
  assert.equal(failed.message, "token refresh failed. Codex desktop was reopened");

  const unverified = await failingRun({ closeUnverified: true });
  assert.match(unverified.message, /Could not confirm that Codex closed.*reopened/);
  assert.ok(!unverified.events.includes("switch"));

  const stuck = await failingRun({ switchFails: true, reopenFails: true });
  assert.equal(stuck.message, "token refresh failed. Codex desktop could not be reopened: launch failed");

  for (const run of [failed, unverified, stuck]) {
    assert.equal(run.events.filter((event) => event === "reopen_closed_codex_desktop").length, 1);
  }
});

test("turning auto-switch off while recovery is prepared leaves Codex running", async () => {
  const { events, message } = await failingRun({ disableDuringPrepare: true });
  assert.match(message, /turned off before closing/);
  assert.ok(!events.includes("close"));
  assert.ok(!events.includes("reopen_closed_codex_desktop"));
});

test("a tray switch before the desktop is back is kept and stops conversation recovery", async () => {
  const { events, message } = await failingRun({ trayChoice: true });
  assert.match(message, /active account changed; interrupted conversations were not resumed/);
  assert.equal(events.filter((event) => event === "switch").length, 1);
});

test("early desktop switch only prepares quota-stopped chats and still runs recovery", async () => {
  const events: string[] = [];
  let active = "source";
  await runAutomaticDesktopSwitch({
    accountId: "next",
    sourceId: "source",
    forceClose: true,
    early: true,
    autoResumeSessions: true,
    isAutoSwitchEnabled: () => true,
    invoke: async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
      events.push(command);
      if (command === "get_live_active_account_info") return account(active) as T;
      if (command === "prepare_codex_session_recovery") {
        assert.deepEqual(args, { onlyQuotaStopped: true });
        return 1 as T;
      }
      if (command === "reopen_closed_codex_desktop") {
        assert.equal(args?.expectedAccountId, "next");
        assert.equal(args?.recoverGoals, true);
        return undefined as T;
      }
      if (command === "resume_codex_session_recovery") {
        return { resumed: ["session"], skipped: [], failed: [], timed_out: false } as T;
      }
      throw new Error(command);
    },
    closeProcesses: async (reopen, force, requireAllDesktops, requireIdle) => {
      assert.deepEqual([reopen, force, requireAllDesktops, requireIdle], [true, false, true, true]);
      return { processInfo: { count: 0, background_count: 0, can_switch: true, pids: [] }, reopenToken: "reopen" };
    },
    switchAccount: async id => { active = id; },
    onRecoveryStateChange: () => {},
    showToast: () => {},
    formatError: String,
    createProgressChannel: async onMessage => onMessage,
  });
  assert.ok(events.includes("resume_codex_session_recovery"));
});

test("automatic desktop switch preserves conversation recovery when enabled and cancels on close rejection", async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: { getItem: (key: string) => key === "desktop-reopen-keep-minimized" ? "true" : null } },
  });
  const events: string[] = [];
  const states: RecoveryState[] = [];
  let active = "source";
  await runAutomaticDesktopSwitch({
    accountId: "next",
    sourceId: "source",
    forceClose: false,
    autoResumeSessions: true,
    isAutoSwitchEnabled: () => true,
    invoke: async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
      events.push(command);
      if (command === "get_live_active_account_info") return account(active) as T;
      if (command === "prepare_codex_session_recovery") return 2 as T;
      if (command === "reopen_closed_codex_desktop") {
        assert.deepEqual(args, { token: "reopen-1", keepMinimized: true, recoverGoals: true, expectedAccountId: "next" });
        return undefined as T;
      }
      if (command === "resume_codex_session_recovery") {
        const send = args?.onProgress as (progress: RecoveryProgress) => void;
        send({ completed: 1, total: 2, current_session_id: "s1" });
        return { resumed: ["s1", "s2"], skipped: [], failed: [], timed_out: false } as T;
      }
      throw new Error(command);
    },
    closeProcesses: async (reopen, force, requireAllDesktops) => {
      events.push(`close:${reopen}:${force}:${requireAllDesktops}`);
      return { processInfo: { count: 0, background_count: 0, can_switch: true, pids: [] } as CodexProcessInfo, reopenToken: "reopen-1" };
    },
    switchAccount: async (targetId, expectedSourceId) => {
      events.push(`switch:${expectedSourceId}->${targetId}`);
      active = targetId;
    },
    onRecoveryStateChange: (state) => { states.push(state); },
    showToast: () => {},
    formatError: String,
    createProgressChannel: async (onMessage) => onMessage,
  });
  assert.deepEqual(events, [
    "get_live_active_account_info",
    "prepare_codex_session_recovery",
    "close:true:false:true",
    "get_live_active_account_info",
    "switch:source->next",
    "reopen_closed_codex_desktop",
    "get_live_active_account_info",
    "resume_codex_session_recovery",
  ]);
  assert.deepEqual(states, [
    { status: "running", progress: { completed: 0, total: 2, current_session_id: null } },
    { status: "running", progress: { completed: 1, total: 2, current_session_id: "s1" } },
    { status: "complete", report: { resumed: ["s1", "s2"], skipped: [], failed: [], timed_out: false } },
  ]);

  const rejectedEvents: string[] = [];
  await assert.rejects(
    runAutomaticDesktopSwitch({
      accountId: "next",
      sourceId: "source",
      forceClose: false,
      autoResumeSessions: true,
      isAutoSwitchEnabled: () => true,
      invoke: async <T>(command: string): Promise<T> => {
        rejectedEvents.push(command);
        if (command === "get_live_active_account_info") return account("source") as T;
        if (command === "prepare_codex_session_recovery") return 1 as T;
        if (command === "cancel_codex_session_recovery") return undefined as T;
        throw new Error(command);
      },
      closeProcesses: async (_reopen, _force, requireAllDesktops) => {
        assert.equal(requireAllDesktops, true);
        throw new Error("Running Codex processes include sessions that cannot be reopened automatically");
      },
      switchAccount: async () => { rejectedEvents.push("switch"); },
      onRecoveryStateChange: () => { rejectedEvents.push("state"); },
      showToast: () => {},
      formatError: String,
    }),
    /cannot be reopened automatically/,
  );
  assert.deepEqual(rejectedEvents, [
    "get_live_active_account_info",
    "prepare_codex_session_recovery",
    "cancel_codex_session_recovery",
  ]);
});

test("disabling while closing reopens the original desktop without switching", async () => {
  for (const noRecovery of [true, false]) {
    const { events, message } = await failingRun({ disableDuringClose: true, noRecovery });
    assert.match(message, /turned off/);
    assert.ok(!events.includes("switch"));
    assert.equal(events.includes("cancel_codex_session_recovery"), !noRecovery);
    assert.equal(events.filter(e => e === "reopen_closed_codex_desktop").length, 1);
  }
});
