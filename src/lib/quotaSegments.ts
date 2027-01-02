export interface QuotaSegments {
  remaining: number;
  awaitingReset: number;
  elapsed: number;
}

export function quotaSegments(
  usedPercent: number,
  resetAt: number | null | undefined,
  windowMinutes: number | null | undefined,
  now: number,
): QuotaSegments {
  const used = Math.min(100, Math.max(0, usedPercent));
  const elapsedFraction = resetAt != null && Number.isFinite(resetAt)
    && windowMinutes != null && Number.isFinite(windowMinutes) && windowMinutes > 0
    ? Math.max(0, Math.min(1, 1 - (resetAt - now) / (windowMinutes * 60)))
    : 0;
  const elapsed = used * elapsedFraction;
  return { remaining: 100 - used, elapsed, awaitingReset: used - elapsed };
}
