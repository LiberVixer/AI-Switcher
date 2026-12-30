import type { UsageInfo } from "../types";

const WEEK_MINUTES = 7 * 24 * 60;
const WEEK_SECONDS = WEEK_MINUTES * 60;

export interface WeeklyReading {
  unverified?: boolean;
  used_percent: number | null;
  resets_at: number | null;
}

export function codexWeeklyReading(usage?: UsageInfo): WeeklyReading | undefined {
  if (!usage || usage.error) return;
  if (usage.secondary_window_minutes === WEEK_MINUTES) {
    return { used_percent: usage.secondary_used_percent, resets_at: usage.secondary_resets_at };
  }
  if (usage.primary_window_minutes === WEEK_MINUTES) {
    return { used_percent: usage.primary_used_percent, resets_at: usage.primary_resets_at };
  }
  const weekly = usage.windows?.find(({ id }) => id === "seven_day");
  if (weekly) return weekly;
  if (usage.secondary_window_minutes == null) {
    return { used_percent: usage.secondary_used_percent, resets_at: usage.secondary_resets_at };
  }
}

export function summarizeWeeklyQuota(readings: Iterable<WeeklyReading | undefined>, now: number) {
  let accounts = 0;
  let stale = 0;
  let totalUsed = 0;
  let nextReset: number | null = null;
  for (const reading of readings) {
    const used = reading?.used_percent;
    if (used == null || !Number.isFinite(used) || used < 0) continue;
    accounts++;
    totalUsed += Math.min(100, used);

    const reset = reading?.resets_at;
    if (reading?.unverified || (reset != null && reset <= now)) stale++;
    if (reset != null && Number.isFinite(reset) && reset > now && (nextReset === null || reset < nextReset)) {
      nextReset = reset;
    }
  }
  if (!accounts) return null;

  const used = totalUsed / accounts;
  const timeRemaining = nextReset === null ? 1 : Math.min(1, (nextReset - now) / WEEK_SECONDS);
  const awaitingReset = used * timeRemaining;
  return { accounts, stale, remaining: 100 - used, elapsed: used - awaitingReset, awaitingReset, nextReset };
}
