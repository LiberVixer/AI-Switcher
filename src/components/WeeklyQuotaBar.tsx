import { useQuotaClock } from "../hooks/useQuotaClock";
import { QuotaTrack } from "./QuotaTrack";
import { t } from "../i18n";
import { clockOptions } from "../lib/clockFormat";
import { resetCountdown } from "../lib/usageTime";
import { summarizeWeeklyQuota, type WeeklyReading } from "../lib/weeklyQuota";

const percentages = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

export function WeeklyQuotaBar({ readings }: { readings: (WeeklyReading | undefined)[] }) {
  const now = useQuotaClock();
  const quota = summarizeWeeklyQuota(readings, now);
  if (!quota) {
    const title = `${t("Weekly Limit")} · ${t("No rate limit data")}`;
    return <div dir="ltr" role="img" aria-label={title} title={title} className="mt-2 h-1.5 w-full rounded-full bg-gray-300 dark:bg-gray-700" />;
  }

  const reset = quota.nextReset === null ? t("Next weekly reset is unknown") : [
    resetCountdown(quota.nextReset, now),
    new Date(quota.nextReset * 1000).toLocaleString(undefined, {
      month: "short", day: "numeric", ...clockOptions(),
    }),
  ].join(" · ");
  const warning = quota.stale ? t("Outdated readings · {0} of {1}", quota.stale, quota.accounts) : "";
  const details = [t("{0}% left", percentages.format(quota.remaining)), reset, warning].filter(Boolean).join(" · ");
  const label = t("Weekly quota across {0} accounts", quota.accounts);
  return (
    <>
    <QuotaTrack segments={quota} label={label} details={details} className="mt-2 h-1.5" />
    {warning && <p role="status" className="mt-1 text-right text-xs text-amber-700 dark:text-amber-300">{warning}</p>}
    </>
  );
}
