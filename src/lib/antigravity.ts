import type { AntigravityQuota, AntigravityWarmup, UsageInfo } from "../types";

const OUTCOMES = {
  started: "5h window started",
  already_open: "already open",
  unconfirmed: "message sent, window not confirmed",
  skipped: "nothing sent",
  failed: "failed",
};

const READS_KEY = "codex-switcher-antigravity-reads-quota";
const TIMED_EMAIL_KEY = "codex-switcher-antigravity-timed-email";
const GEMINI_FULL = 99.5;
const CONFIRMED_FOR_SECONDS = 30 * 60;

export function nextAntigravityProfile(
  names: string[],
  active: string[],
  seen: ReadonlyMap<string, AntigravityQuota>,
  now: number,
  failed: Readonly<Record<string, number>> = {},
): string | undefined {
  const current = seen.get(active[0]);
  const gemini = (quota: AntigravityQuota) => quota.windows.filter(window => window.id.startsWith("Gemini-"));
  if (!current?.email || now - current.read_at > 5 * 60 ||
      !gemini(current).some(window => window.used_percent >= GEMINI_FULL)) return;
  const start = names.indexOf(active[0]) + 1;
  return [...names.slice(start), ...names.slice(0, start)].find(name => {
    if (active.includes(name) || Object.prototype.hasOwnProperty.call(failed, name)) return false;
    const quota = seen.get(name);
    if (!quota?.email || quota.email === current.email || now - quota.read_at > CONFIRMED_FOR_SECONDS) return false;
    const windows = gemini(quota);
    return windows.some(window => window.id === "Gemini-5h") && windows.some(window => window.id === "Gemini-Weekly") &&
      windows.every(window => window.used_percent < GEMINI_FULL && (window.resets_at === null || window.resets_at > now));
  });
}

/** Remembers that Antigravity is in use, for the default tab on startup. */
export function hasReadAntigravityUsage(): boolean {
  try {
    return window.localStorage.getItem(READS_KEY) === "true";
  } catch {
    return false;
  }
}

export function markAntigravityUsageRead(): void {
  try {
    window.localStorage.setItem(READS_KEY, "true");
  } catch {
    // The default tab preference could not be saved.
  }
}

/** Whom the timer warms up: the account that was shown when it was switched on. */
export function readTimedEmail(): string | null {
  try {
    return window.localStorage.getItem(TIMED_EMAIL_KEY);
  } catch {
    return null;
  }
}

export function writeTimedEmail(email: string): void {
  window.localStorage.setItem(TIMED_EMAIL_KEY, email);
}

/** One line for all groups of models, and whether one of them needs a look. */
export function describeAntigravityWarmup(
  { groups }: AntigravityWarmup,
  translate: (text: string) => string = (text) => text,
) {
  if (groups.length === 0) {
    return {
      message: translate("Antigravity: another account is signed in now. Nothing was sent. Press again to warm it up"),
      isProblem: true,
    };
  }
  const message = groups
    .map(({ group, outcome, detail }) => `${group}: ${translate(OUTCOMES[outcome])}${detail ? ` (${detail})` : ""}`)
    .join(". ");
  const isProblem = groups.some(({ outcome }) => outcome !== "started" && outcome !== "already_open");
  return { message: `Antigravity: ${message}`, isProblem };
}

/** The quota in the form that the usage bars take. */
export function antigravityUsage({ windows }: AntigravityQuota, translate = (text: string) => text): UsageInfo {
  const session = windows.find(({ id }) => id === "Gemini-5h");
  const weekly = windows.find(({ id }) => id === "Gemini-Weekly");
  return {
    account_id: "antigravity",
    plan_type: null,
    primary_used_percent: session?.used_percent ?? null,
    primary_window_minutes: session?.window_minutes ?? null,
    primary_resets_at: session?.resets_at ?? null,
    secondary_used_percent: weekly?.used_percent ?? null,
    secondary_window_minutes: weekly?.window_minutes ?? null,
    secondary_resets_at: weekly?.resets_at ?? null,
    windows: windows.map(window => ({
      ...window,
      label: window.label.replace(/\((5h|Weekly)\)$/, (_, term: string) => `(${translate(term)})`),
    })),
    has_credits: null,
    unlimited_credits: null,
    credits_balance: null,
    error: null,
  };
}
