import { useQuotaClock } from "../hooks/useQuotaClock";
import { t } from "../i18n";
import { weeklyResetPriority } from "../lib/codexQuotaPriority";
import { resetCountdown } from "../lib/usageTime";
import type { UsageInfo } from "../types";

export function WeeklyResetBadge({ usage }: { usage?: UsageInfo }) {
  const now = useQuotaClock();
  const priority = weeklyResetPriority(usage, now);
  if (!priority || priority.tier === "normal") return null;
  const urgent = priority.tier === "urgent";
  const label = urgent ? t("Urgent weekly reset") : t("Weekly reset within 24 hours");
  return (
    <span role="img" aria-label={label} title={`${label} · ${resetCountdown(priority.resetAt, now)}`}
      className="shrink-0 p-0.5 text-sm leading-none">
      {urgent ? "🔥" : "⚡"}
    </span>
  );
}
