import type { UsageInfo, UsageWindow } from "../types";

const SESSION_MINUTES = 5 * 60;
const WEEK_MINUTES = 7 * 24 * 60;

const knownPeriods = new Map([
  ["five_hour", SESSION_MINUTES],
  ["gemini-5h", SESSION_MINUTES],
  ["claude & gpt-5h", SESSION_MINUTES],
  ["seven_day", WEEK_MINUTES],
  ["gemini-weekly", WEEK_MINUTES],
  ["claude & gpt-weekly", WEEK_MINUTES],
]);

function isMonthly(window: UsageWindow): boolean {
  return window.id.toLowerCase() === "monthly"
    || window.label.toLowerCase() === "monthly"
    || (window.window_minutes != null
      && window.window_minutes >= 28 * 1440 && window.window_minutes <= 31 * 1440);
}

function sameWindow(explicit: UsageWindow, slot: UsageWindow): boolean {
  const id = explicit.id.toLowerCase();
  if (isMonthly(explicit) && isMonthly(slot)) {
    return explicit.used_percent === slot.used_percent;
  }
  const isSession = id === "five_hour" || id === "gemini-5h";
  const isWeekly = id === "seven_day" || id === "gemini-weekly";
  return (isSession || isWeekly) && explicit.window_minutes === slot.window_minutes;
}

export function quotaWindows(usage: UsageInfo): UsageWindow[] {
  const primary = {
    id: "primary",
    label: "5h Limit",
    used_percent: usage.primary_used_percent,
    window_minutes: usage.primary_window_minutes ?? SESSION_MINUTES,
    resets_at: usage.primary_resets_at ?? null,
  };
  const secondary = {
    id: "secondary",
    label: "Weekly Limit",
    used_percent: usage.secondary_used_percent,
    window_minutes: usage.secondary_window_minutes ?? WEEK_MINUTES,
    resets_at: usage.secondary_resets_at ?? null,
  };
  const explicit = (usage.windows ?? [])
    .filter(window => Number.isFinite(window.used_percent))
    .map(window => ({
      ...window,
      window_minutes: window.window_minutes ?? knownPeriods.get(window.id.toLowerCase()) ?? null,
      resets_at: window.resets_at ?? null,
    }));

  const missingSlots: UsageWindow[] = [];
  for (const slot of [primary, secondary]) {
    if (slot.used_percent == null || !Number.isFinite(slot.used_percent)) continue;
    const reading = { ...slot, used_percent: slot.used_percent };
    const corresponding = explicit.find(window => sameWindow(window, reading));
    if (!corresponding) {
      missingSlots.push(reading);
    } else {
      corresponding.window_minutes ??= reading.window_minutes;
      if (corresponding.used_percent === reading.used_percent) {
        corresponding.resets_at ??= reading.resets_at;
      }
    }
  }
  return [...missingSlots, ...explicit];
}
