import { t } from "../i18n/index.ts";
import { quotaWindows } from "./quotaWindows.ts";
import type { UsageInfo } from "../types";

export interface ShownWindow {
  label: string;
  used: number;
  resetAt: number | null;
  windowMinutes: number | null;
  isLongWindow: boolean;
}

export function shownWindows(usage: UsageInfo | undefined): ShownWindow[] {
  if (!usage || usage.error) return [];
  return quotaWindows(usage).map(window => {
    const duration = window.window_minutes ?? 0;
    const id = window.id.toLowerCase();
    const monthly = id === "monthly" || window.label.toLowerCase() === "monthly";
    let label = monthly ? t("Monthly") : t(window.label);
    if (id === "primary" || id === "secondary" || id === "five_hour" || id === "seven_day") {
      label = duration === 300 ? t("Session")
        : duration === 7 * 1440 ? t("Weekly")
        : duration >= 28 * 1440 && duration <= 31 * 1440 ? t("Monthly")
        : duration >= 1440 ? t("{0}d", Math.ceil(duration / 1440)) : t("{0}h", Math.ceil(duration / 60));
    }
    return {
      label, used: window.used_percent, resetAt: window.resets_at,
      windowMinutes: window.window_minutes, isLongWindow: monthly || duration >= 1440,
    };
  });
}
