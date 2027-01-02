import type { QuotaSegments } from "../lib/quotaSegments";

export function QuotaTrack({ segments, label, details, className }: {
  segments: QuotaSegments;
  label: string;
  details: string;
  className: string;
}) {
  return (
    <span
      dir="ltr"
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={segments.remaining}
      aria-valuetext={details}
      title={`${label} · ${details}`}
      className={`flex w-full overflow-hidden rounded-full bg-gray-300 dark:bg-gray-700 ${className}`}
    >
      <span aria-hidden="true" className="shrink-0 bg-emerald-500" style={{ width: `${segments.remaining}%` }} />
      <span aria-hidden="true" className="shrink-0 bg-blue-500" style={{ width: `${segments.elapsed}%` }} />
      <span aria-hidden="true" className="shrink-0 bg-gray-300 dark:bg-gray-700" style={{ width: `${segments.awaitingReset}%` }} />
    </span>
  );
}
