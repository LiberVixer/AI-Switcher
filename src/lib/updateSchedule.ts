export interface UpdateCheck {
  at: number;
  current: string;
  available: string | null;
  error?: string;
  failures?: number;
  lastSuccess?: number;
}

export function failedCheck(previous: UpdateCheck | null, current: string, at: number, error: string): UpdateCheck {
  return {
    at, current, error,
    available: previous?.available ?? null,
    lastSuccess: previous?.lastSuccess ?? (previous?.error ? undefined : previous?.at),
    failures: Math.min(5, (previous?.failures ?? 0) + 1),
  };
}

export function updateDue(result: UpdateCheck | null, now: number): boolean {
  if (!result || now < result.at) return true;
  const minutes = result.error ? Math.min(60, 5 * 2 ** ((result.failures || 1) - 1)) : 1440;
  return now - result.at >= minutes * 60_000;
}
