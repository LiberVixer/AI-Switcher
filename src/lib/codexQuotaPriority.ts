import type { AccountInfo, UsageInfo } from "../types";
import { codexWeeklyReading } from "./weeklyQuota.ts";

const URGENT_SECONDS = (4 * 60 + 30) * 60;
const SOON_SECONDS = 24 * 60 * 60;
const SESSION_MINUTES = 5 * 60;
const priorityOrder = { urgent: 0, soon: 1, normal: 2 } as const;

function isUsable(used: number | null | undefined): used is number {
  return used != null && Number.isFinite(used) && used >= 0 && used < 100;
}

export function weeklyResetPriority(usage: UsageInfo | undefined, now: number) {
  const weekly = codexWeeklyReading(usage);
  if (!weekly || !isUsable(weekly.used_percent)) return;
  const reset = weekly.resets_at;
  const resetAt = reset != null && Number.isFinite(reset) && reset > 0 ? reset : null;
  if (resetAt !== null && resetAt <= now) return;
  const seconds = resetAt === null ? Infinity : resetAt - now;
  const tier = seconds <= URGENT_SECONDS ? "urgent" : seconds <= SOON_SECONDS ? "soon" : "normal";
  return { tier, resetAt, remaining: 100 - weekly.used_percent } as const;
}

export function codexSwitchPriority(usage: UsageInfo, now: number) {
  const weekly = weeklyResetPriority(usage, now);
  if (!weekly) return;
  const session = usage.windows?.find(({ id }) => id === "five_hour");
  if (session) {
    if (!isUsable(session.used_percent) || (session.resets_at != null && !(session.resets_at > now))) return;
    return weekly;
  }
  const slot = usage.secondary_window_minutes === SESSION_MINUTES
    ? "secondary"
    : usage.primary_window_minutes == null || usage.primary_window_minutes === SESSION_MINUTES
      ? "primary"
      : null;
  if (!slot || !isUsable(usage[`${slot}_used_percent`])) return;
  const reset = usage[`${slot}_resets_at`];
  if (reset != null && !(reset > now)) return;
  return weekly;
}

type Priority = NonNullable<ReturnType<typeof weeklyResetPriority>>;

export function compareCodexPriority(a: Priority, b: Priority): number {
  const tier = priorityOrder[a.tier] - priorityOrder[b.tier];
  if (tier) return tier;
  const aReset = a.resetAt ?? Infinity;
  const bReset = b.resetAt ?? Infinity;
  const deadline = aReset === bReset ? 0 : aReset - bReset;
  const remaining = b.remaining - a.remaining;
  return a.tier === "normal" ? remaining || deadline : deadline || remaining;
}

export function shouldSwitchEarly(candidate: Priority, current: Priority | undefined): boolean {
  return candidate.tier === "urgent" && candidate.resetAt !== null
    && (current?.tier !== "urgent" || current.resetAt === null || candidate.resetAt < current.resetAt);
}

interface CodexCandidate {
  id: string;
  auth_mode?: AccountInfo["auth_mode"];
}

export function codexCandidates<T extends CodexCandidate>(accounts: readonly T[], activeId?: string): T[] {
  const index = accounts.findIndex(account => account.id === activeId);
  const ordered = index < 0 ? accounts : [...accounts.slice(index + 1), ...accounts.slice(0, index)];
  return ordered.filter(account => account.auth_mode === "chat_g_p_t");
}

export function sortByCodexPriority<T extends CodexCandidate & { usage?: UsageInfo }>(
  accounts: readonly T[], activeId: string | undefined, now: number, reverse: boolean,
): T[] {
  const ranked = codexCandidates(accounts, activeId).flatMap(account => {
    const priority = account.usage && codexSwitchPriority(account.usage, now);
    return priority ? [{ account, priority }] : [];
  }).sort((a, b) => reverse
    ? compareCodexPriority(b.priority, a.priority)
    : compareCodexPriority(a.priority, b.priority));
  const rankedIds = new Set(ranked.map(({ account }) => account.id));
  return [
    ...ranked.map(({ account }) => account),
    ...accounts.filter(account => account.id !== activeId && !rankedIds.has(account.id)),
  ];
}
