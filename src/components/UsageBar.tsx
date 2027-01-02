import { QuotaTrack } from "./QuotaTrack";
import { useQuotaClock } from "../hooks/useQuotaClock";
import { quotaSegments } from "../lib/quotaSegments";
import { quotaWindows } from "../lib/quotaWindows";
import { resetCountdown } from "../lib/usageTime";
import { clockOptions } from "../lib/clockFormat";
import { t } from "../i18n";
import type { UsageInfo } from "../types";
import { formatProviderUsageError, formatUsageError } from "../lib/usageError";

interface UsageBarProps {
  usage?: UsageInfo;
  loading?: boolean;
  /** The account is of another provider than Codex. */
  isProvider?: boolean;
  compact?: boolean;
  savedReading?: boolean;
}

function formatExactResetTime(resetAt: number | null | undefined): string {
  if (!resetAt) return "";

  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    ...clockOptions(),
  }).format(new Date(resetAt * 1000));
}

function formatWindowDuration(minutes: number | null | undefined): string {
  if (!minutes) return "";
  if (minutes < 60) return t("{0}m", minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("{0}h", hours);
  return t("{0}d", Math.floor(hours / 24));
}

function RateLimitBar({
  label,
  explicitLabel,
  usedPercent,
  windowMinutes,
  resetsAt,
  compact,
  savedReading,
}: {
  label: string;
  explicitLabel?: string;
  usedPercent: number;
  windowMinutes?: number | null;
  resetsAt?: number | null;
  compact?: boolean;
  savedReading?: boolean;
}) {
  const now = useQuotaClock();
  const segments = quotaSegments(usedPercent, resetsAt, windowMinutes, now);
  const remainingLabel = t("{0}% left", segments.remaining.toFixed(0));

  const windowLabel = formatWindowDuration(windowMinutes);
  const pastReset = savedReading && !!resetsAt && resetsAt <= now;
  const resetLabel = pastReset ? t("Outdated quota reading") : resetCountdown(resetsAt, now);
  const exactResetLabel = formatExactResetTime(resetsAt);
  const displayLabel = explicitLabel ?? (windowLabel ? t("{0} limit", windowLabel) : label);

  const details = [remainingLabel, resetLabel ?? t("Reset time unknown"), exactResetLabel].filter(Boolean).join(" · ");

  return (
    <div className={compact ? "min-w-0" : "space-y-1"}>
      <div className={`flex justify-between text-gray-500 dark:text-gray-400 ${compact ? "gap-1 text-[11px] leading-[14px]" : "gap-2 text-xs"}`}>
        <span className={compact ? "min-w-0 truncate" : "max-w-[45%] shrink-0 [overflow-wrap:anywhere]"} title={compact ? displayLabel : undefined}>{displayLabel}</span>
        <span className={compact ? "shrink-0 whitespace-nowrap text-right tabular-nums" : "text-right text-balance"}
          title={compact ? details : undefined}>
          <span className="inline-block">{compact ? `${segments.remaining.toFixed(0)}%` : remainingLabel}</span>
          {resetLabel && <> · <span className="inline-block">{compact && !pastReset ? resetCountdown(resetsAt, now, true) : resetLabel}</span></>}
          {!compact && resetLabel && exactResetLabel && <> <span className="inline-block">({exactResetLabel})</span></>}
        </span>
      </div>
      <QuotaTrack segments={segments} label={displayLabel} details={details} className={compact ? "h-[3px]" : "h-1.5"} />
    </div>
  );
}

export function UsageBar({
  usage,
  loading,
  isProvider = false,
  compact = false,
  savedReading = false,
}: UsageBarProps) {
  if (loading && !usage) {
    return (
      <div className="space-y-2">
        <div className="text-xs text-gray-400 dark:text-gray-500 italic animate-pulse">
          {t("Fetching usage...")}
        </div>
        <div className="h-1.5 bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden animate-pulse">
          <div className="h-full w-2/3 bg-gray-200 dark:bg-gray-700"></div>
        </div>
      </div>
    );
  }

  if (!usage) {
    return (
      <div className="text-xs text-gray-400 dark:text-gray-500 italic py-1 animate-pulse">
        {t("Fetching usage...")}
      </div>
    );
  }

  if (usage.error) {
    const { title, message } = isProvider
      ? formatProviderUsageError(usage.error)
      : formatUsageError(usage.error);
    return (
      <div className="py-1 text-xs text-gray-500 dark:text-gray-400" role="status">
        <div className="font-medium text-gray-700 dark:text-gray-300">{t(title)}</div>
        <div>{message === usage.error ? message : t(message)}</div>
      </div>
    );
  }

  const windows = quotaWindows(usage);

  if (!windows.length) {
    return (
      <div className="text-xs text-gray-400 dark:text-gray-500 italic py-1">
        {t("No rate limit data")}
      </div>
    );
  }

  return (
    <div className={compact ? "grid gap-x-4 gap-y-0.5 @min-[36rem]:grid-cols-2" : "space-y-2"}>
      {windows.map((win) => {
        let label = t(win.label);
        const explicit = win.id !== "primary" && win.id !== "secondary";
        if (explicit && compact && win.window_minutes) {
          label = label.replace(/\([^()]+\)$/, `(${formatWindowDuration(win.window_minutes)})`);
        }
        return (
          <RateLimitBar
            key={win.id}
            label={label}
            explicitLabel={explicit ? label : undefined}
            usedPercent={win.used_percent}
            windowMinutes={win.window_minutes}
            resetsAt={win.resets_at}
            compact={compact}
            savedReading={savedReading}
          />
        );
      })}
      {usage.credits_balance && (
        <div className="text-xs text-gray-500 dark:text-gray-400">
          {t("Credits:")} {usage.credits_balance}
        </div>
      )}
    </div>
  );
}
