import { useEffect, useState } from "react";
import { t } from "../i18n";
import { clockOptions } from "../lib/clockFormat";
import { resetCountdown } from "../lib/usageTime";
import { summarizeWeeklyQuota, type WeeklyReading } from "../lib/weeklyQuota";

const nowSeconds = () => Math.floor(Date.now() / 1000);
const percentages = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const trackClass = "mt-2 h-1.5 w-full overflow-hidden rounded-full bg-gray-300 dark:bg-gray-700";

export function WeeklyQuotaBar({ readings }: { readings: (WeeklyReading | undefined)[] }) {
  const [now, setNow] = useState(nowSeconds);
  useEffect(() => {
    const updateTime = () => setNow(nowSeconds());
    const timer = window.setInterval(updateTime, 30_000);
    window.addEventListener("focus", updateTime);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", updateTime);
    };
  }, []);

  const quota = summarizeWeeklyQuota(readings, now);
  if (!quota) {
    const title = `${t("Weekly Limit")} · ${t("No rate limit data")}`;
    return <div dir="ltr" role="img" aria-label={title} title={title} className={trackClass} />;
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
    <div
      dir="ltr"
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={quota.remaining}
      aria-valuetext={details}
      title={`${label} · ${details}`}
      className={`flex ${trackClass}`}
    >
      <div aria-hidden="true" className="shrink-0 bg-emerald-500" style={{ width: `${quota.remaining}%` }} />
      <div aria-hidden="true" className="shrink-0 bg-blue-500" style={{ width: `${quota.elapsed}%` }} />
      <div aria-hidden="true" className="shrink-0 bg-gray-300 dark:bg-gray-700" style={{ width: `${quota.awaitingReset}%` }} />
    </div>
    {warning && <p role="status" className="mt-1 text-right text-xs text-amber-700 dark:text-amber-300">{warning}</p>}
    </>
  );
}
