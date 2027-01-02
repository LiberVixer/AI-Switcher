import type { AccountInfo, CodexProcessInfo, UsageInfo } from "../types";
import { desktopReopenArgs, finishForceClose } from "./desktopReopen.ts";
import { finishSessionRecovery, type RecoveryProgress, type RecoveryState } from "./sessionRecovery.ts";
import { codexCandidates, codexSwitchPriority, compareCodexPriority, shouldSwitchEarly, weeklyResetPriority } from "./codexQuotaPriority.ts";

export const AUTO_SWITCH_STORAGE_KEY = "auto-switch-exhausted-codex-account";
export const AUTO_SWITCH_INTERVAL_MS = 60_000;
export const AUTO_SWITCH_COOLDOWN_MS = 5 * 60_000;
const CANDIDATE_CACHE_SECONDS = 5 * 60;

export function readAutoSwitchEnabled(): boolean {
  try { return window.localStorage.getItem(AUTO_SWITCH_STORAGE_KEY) === "true"; }
  catch { return false; }
}

export function quotaState(usage: UsageInfo, now = Math.floor(Date.now() / 1000)): "available" | "exhausted" | "unknown" {
  if (usage.error) return "unknown";
  // Credits can still fund requests after an included usage window is exhausted.
  if (usage.unlimited_credits === true || usage.has_credits === true) return "available";
  const windows = [
    [usage.primary_used_percent, usage.primary_window_minutes, usage.primary_resets_at],
    [usage.secondary_used_percent, usage.secondary_window_minutes, usage.secondary_resets_at],
  ].filter((window) => window.some((value) => value != null));
  const isCurrent = (reset: number | null | undefined) => reset == null || (Number.isFinite(reset) && reset > now);
  if (windows.some(([used, , reset]) => used != null && Number.isFinite(used) && used >= 100 && isCurrent(reset))) return "exhausted";
  if (!windows.length || windows.some(([used, , reset]) => used == null || !Number.isFinite(used) || used < 0 || !isCurrent(reset))) return "unknown";
  return "available";
}

interface AutoSwitchDependencies {
  invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  cancelled: () => boolean;
  switchAccount: (target: AccountInfo, sourceId: string, reopen: boolean, early: boolean) => Promise<void>;
  cache?: Map<string, QuotaSample>;
  onUsage?: (usage: UsageInfo) => void;
  now?: () => number;
}

export interface QuotaSample {
  usage: UsageInfo | null;
  checkedAt: number;
}

function isRecent(sample: QuotaSample, now: number): boolean {
  return now >= sample.checkedAt && now - sample.checkedAt < CANDIDATE_CACHE_SECONDS
    && ![sample.usage?.primary_resets_at, sample.usage?.secondary_resets_at, ...(sample.usage?.windows ?? []).map(window => window.resets_at)]
      .some(reset => reset != null && reset > sample.checkedAt && reset <= now);
}

export async function checkQuotaAutoSwitch({
  invoke, cancelled, switchAccount, cache = new Map(), onUsage, now = () => Math.floor(Date.now() / 1000),
}: AutoSwitchDependencies): Promise<{ message: string; switched: boolean }> {
  const result = (message: string, switched = false) => ({ message, switched });
  const monitoring = "Monitoring quota. The active account still has capacity.";
  const readUsage = async (id: string) => {
    const usage = await invoke<UsageInfo>("get_usage", { accountId: id });
    if (!cancelled()) onUsage?.(usage);
    return usage;
  };
  const sampleCandidate = async (account: AccountInfo, allowCache: boolean) => {
    const stored = cache.get(account.id);
    if (allowCache && stored && isRecent(stored, now())) return stored.usage;
    const checkedAt = now();
    const usage = await readUsage(account.id).catch(() => null);
    if (!cancelled()) cache.set(account.id, { usage, checkedAt });
    return usage;
  };
  const active = await invoke<AccountInfo | null>("get_live_active_account_info");
  if (!active || active.auth_mode !== "chat_g_p_t") return result("Waiting for Codex to be signed in to the active ChatGPT account.");
  const usage = await readUsage(active.id);
  const state = quotaState(usage, now());
  if (state === "unknown") return result("Could not confirm the active account’s quota. No switch made.");
  const early = state === "available";
  const accounts = await invoke<AccountInfo[]>("list_accounts");
  if (!accounts.some(account => account.id === active.id)) return result("The active account changed. Checking again next minute.");
  const allCandidates = codexCandidates(accounts, active.id);
  const readings: { account: AccountInfo; usage: UsageInfo | null; verified: boolean }[] = [];
  for (let start = 0; start < allCandidates.length; start += 3) {
    if (cancelled()) return result("Auto-switch check cancelled.");
    readings.push(...await Promise.all(allCandidates.slice(start, start + 3).map(async account => ({
      account, usage: await sampleCandidate(account, early), verified: false,
    }))));
  }
  const ranked = (sourceUsage: UsageInfo) => {
    const timestamp = now();
    const current = weeklyResetPriority(sourceUsage, timestamp);
    return readings.flatMap(row => {
      const priority = row.usage && codexSwitchPriority(row.usage, timestamp);
      return priority && (!early || shouldSwitchEarly(priority, current)) ? [{ row, priority }] : [];
    }).sort((a, b) => compareCodexPriority(a.priority, b.priority));
  };
  let sourceUsage = usage;
  let idleChecked = false;
  for (;;) {
    if (cancelled()) return result("Auto-switch check cancelled.");
    const choice = ranked(sourceUsage)[0];
    if (!choice) return result(early ? monitoring : "No other account has confirmed available quota. Checking again next minute.");
    if (early && !idleChecked) {
      if (await invoke<boolean>("can_switch_codex_early") !== true) {
        return result("Waiting for Codex to finish before switching to an urgent account.");
      }
      idleChecked = true;
    }
    if (!choice.row.verified) {
      choice.row.usage = await sampleCandidate(choice.row.account, false);
      choice.row.verified = true;
      continue;
    }
    const current = await invoke<AccountInfo | null>("get_live_active_account_info");
    if (current?.id !== active.id) return result("The active account changed. No automatic switch made.");
    sourceUsage = await readUsage(active.id);
    if (quotaState(sourceUsage, now()) !== state) return result("The active account’s quota changed. No switch needed.");
    if (ranked(sourceUsage)[0]?.row !== choice.row) continue;
    const desktop = await invoke<{ supported: boolean; desktop_count: number; active_count: number }>("get_codex_reopen_info");
    const reopen = desktop.active_count !== 0;
    if (reopen && (!desktop.supported || desktop.desktop_count !== desktop.active_count)) {
      return result("Auto-switch paused: running Codex processes cannot be reopened automatically.");
    }
    if (cancelled()) return result("Auto-switch check cancelled.");
    if (ranked(sourceUsage)[0]?.row !== choice.row) continue;
    await switchAccount(choice.row.account, active.id, reopen, early);
    return result("Account switched automatically. Monitoring resumes in five minutes.", true);
  }
}

export async function runAutomaticDesktopSwitch(options: {
  accountId: string;
  sourceId: string;
  forceClose: boolean;
  early?: boolean;
  autoResumeSessions: boolean;
  isAutoSwitchEnabled: () => boolean;
  invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  closeProcesses: (
    reopenDesktop: boolean,
    forceClose: boolean,
    requireAllDesktops: boolean,
    requireIdle?: boolean,
  ) => Promise<{ processInfo: CodexProcessInfo | null; reopenToken: string | null } | null>;
  switchAccount: (accountId: string, sourceId: string) => Promise<void>;
  onRecoveryStateChange: (state: RecoveryState) => void;
  showToast: (message: string, isError?: boolean) => void;
  formatError: (err: unknown) => string;
  createProgressChannel?: (onMessage: (progress: RecoveryProgress) => void) => Promise<unknown>;
}): Promise<void> {
  const {
    accountId,
    sourceId,
    forceClose,
    early = false,
    autoResumeSessions,
    isAutoSwitchEnabled,
    invoke,
    closeProcesses,
    switchAccount,
    onRecoveryStateChange,
    showToast,
    formatError,
    createProgressChannel,
  } = options;
  let preparedRecoveryCount = 0;
  let reopened = false;
  // Set while Codex is closed and nothing has tried to reopen it yet.
  let pendingReopenToken: string | null = null;
  try {
    const current = await invoke<AccountInfo | null>("get_live_active_account_info");
    if (current?.id !== sourceId) throw new Error("The active account changed before closing Codex");
    if (!isAutoSwitchEnabled()) throw new Error("Auto-switch was turned off before closing Codex");
    if (autoResumeSessions) {
      preparedRecoveryCount = early
        ? await invoke<number>("prepare_codex_session_recovery", { onlyQuotaStopped: true })
        : await invoke<number>("prepare_codex_session_recovery");
      if (!isAutoSwitchEnabled()) throw new Error("Auto-switch was turned off before closing Codex");
    }
    const result = await closeProcesses(true, forceClose && !early, true, early);
    pendingReopenToken = result?.reopenToken ?? null;
    if (!result?.processInfo?.can_switch) {
      throw new Error("Could not confirm that Codex closed; no account switch was made");
    }
    if (!result.reopenToken) {
      throw new Error("Codex closed, but no desktop reopen token was captured; no account switch was made");
    }
    await finishForceClose(
      { canSwitch: true, reopenToken: result.reopenToken },
      async () => {
        const activeBeforeSwitch = await invoke<AccountInfo | null>("get_live_active_account_info");
        if (activeBeforeSwitch?.id !== sourceId) throw new Error("The active account changed before switching");
        if (!isAutoSwitchEnabled()) throw new Error("Auto-switch was turned off");
        await switchAccount(accountId, sourceId);
        showToast(`Switched account after ${forceClose && !early ? "force closing" : "closing"} Codex.`);
      },
      async (token) => {
        pendingReopenToken = null;
        await invoke("reopen_closed_codex_desktop", {
          ...desktopReopenArgs(token),
          recoverGoals: preparedRecoveryCount > 0,
          expectedAccountId: accountId,
        });
        reopened = true;
        showToast("Account switched. Codex desktop reopened.");
      },
    );
    // A tray switch can land before the desktop is back: keep that choice, but
    // do not continue conversations on an account whose quota was not checked.
    if (preparedRecoveryCount > 0 && reopened) {
      const current = await invoke<AccountInfo | null>("get_live_active_account_info");
      if (current?.id !== accountId) throw new Error("The active account changed; interrupted conversations were not resumed");
    }
    const recoveryCount = preparedRecoveryCount;
    preparedRecoveryCount = 0;
    await finishSessionRecovery({
      preparedCount: recoveryCount,
      reopened,
      enabled: autoResumeSessions,
      hasAccountSwitch: true,
      invoke,
      onStateChange: onRecoveryStateChange,
      formatError,
      createProgressChannel,
    });
    if (!reopened) throw new Error("Account switched, but Codex did not reopen; open Codex manually");
  } catch (err) {
    if (preparedRecoveryCount > 0) {
      await invoke("cancel_codex_session_recovery").catch(() => undefined);
    }
    let message = formatError(err);
    // Nobody may be at the computer, so do not leave Codex closed.
    if (pendingReopenToken) {
      message += await invoke("reopen_closed_codex_desktop", desktopReopenArgs(pendingReopenToken)).then(
        () => ". Codex desktop was reopened",
        (reopenErr) => `. Codex desktop could not be reopened: ${formatError(reopenErr)}`,
      );
    }
    showToast(`Auto-switch paused: ${message}`, true);
    throw new Error(message);
  }
}
