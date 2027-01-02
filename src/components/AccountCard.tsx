import { useCallback, useState, useRef, useEffect, useId, type ReactNode } from "react";
import { t } from "../i18n";
import type { AccountResetCredits, AccountWithUsage } from "../types";
import { invokeBackend } from "../lib/platform";
import { AccountUsageStats } from "./AccountUsageStats";
import { ResetCreditsMenu, type AutomaticReset } from "./ResetCreditsMenu";
import { getResetCreditsDisplayCount, queueResetCreditsCheck } from "../lib/resetCredits";
import { needsRelogin } from "../lib/usageError";
import { MaskIcon } from "./MaskIcon";
import { UsageBar } from "./UsageBar";
import { Modal } from "./Modal";
import { WeeklyResetBadge } from "./WeeklyResetBadge";

const RESET_CREDITS_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
const USAGE_STATS_OPEN_STORAGE_KEY_PREFIX = "usage-stats-open:";

type CodexOnly = "auth_mode" | "subscription_expires_at";

interface AccountCardProps {
  /** Accounts of other providers than Codex have no auth mode. */
  account: Omit<AccountWithUsage, CodexOnly> & Partial<Pick<AccountWithUsage, CodexOnly>>;
  /** Shown as the active account, though a switch may still have something to do. */
  isCurrent?: boolean;
  appName?: string;
  /** Second line under the name. */
  details?: ReactNode;
  metadata?: ReactNode;
  showPlan?: boolean;
  /** Unix time reported by providers that return timestamped quota readings. */
  usageReadAt?: number | null;
  usagePlaceholder?: string;
  switchLabel?: string;
  needsSignIn?: boolean;
  onSwitch: () => void;
  onRelogin?: () => void;
  onWarmup?: () => void | Promise<void>;
  onDelete?: () => void;
  deleteArmed?: boolean;
  deleteDisabled?: boolean;
  onRefresh?: () => void | Promise<unknown>;
  refreshDisabled?: boolean;
  onRename?: (newName: string) => Promise<void>;
  switching?: boolean;
  switchDisabled?: boolean;
  /** The switch has to close the app first. */
  appRunning?: boolean;
  warmingUp?: boolean;
  warmupDisabled?: boolean;
  masked?: boolean;
  onToggleMask?: () => void;
  automaticReset?: AutomaticReset;
  autoWarmupSaving?: boolean;
  autoWarmupEnabled?: boolean;
  autoWarmupManagedByAll?: boolean;
  autoWarmupLabel?: string;
  onToggleAutoWarmup?: () => void;
  compact?: boolean;
}

function formatLastRefresh(date: Date | null): string {
  if (!date) return t("Never");
  const now = new Date();
  const diff = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (diff < 5) return t("Just now");
  if (diff < 60) return `${diff}${t("s ago")}`;
  if (diff < 3600) return `${Math.floor(diff / 60)}${t("m ago")}`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}${t("h ago")}`;
  return date.toLocaleDateString();
}

function getSubscriptionStatus(timestamp: string | null | undefined): {
  label: string;
  className: string;
} {
  if (!timestamp) {
    return {
      label: t("Expiry unavailable"),
      className: "text-gray-400 dark:text-gray-500",
    };
  }

  const expiryDate = new Date(timestamp);
  const formattedDate = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(expiryDate);

  const remainingMs = expiryDate.getTime() - Date.now();
  if (remainingMs <= 0) {
    return {
      label: `${t("Expired")} ${formattedDate}`,
      className: "text-red-500 dark:text-red-400",
    };
  }

  if (remainingMs <= 3 * 24 * 60 * 60 * 1000) {
    return {
      label: `${t("Until")} ${formattedDate}`,
      className: "text-red-500 dark:text-red-400",
    };
  }

  if (remainingMs <= 7 * 24 * 60 * 60 * 1000) {
    return {
      label: `${t("Until")} ${formattedDate}`,
      className: "text-amber-500 dark:text-amber-400",
    };
  }

  return {
    label: `${t("Until")} ${formattedDate}`,
    className: "text-gray-400 dark:text-gray-500",
  };
}

function BlurredText({ children, blur }: { children: React.ReactNode; blur: boolean }) {
  return (
    <span
      className={`transition-all duration-200 select-none ${blur ? "blur-sm" : ""}`}
      style={blur ? { userSelect: "none" } : undefined}
    >
      {children}
    </span>
  );
}

export function AccountCard({
  account,
  isCurrent = account.is_active,
  appName = "Codex",
  details,
  metadata,
  showPlan = true,
  usageReadAt,
  usagePlaceholder,
  switchLabel = t("Switch"),
  needsSignIn = false,
  onSwitch,
  onRelogin,
  onWarmup,
  onDelete,
  deleteArmed = false,
  deleteDisabled = false,
  onRefresh,
  refreshDisabled,
  onRename,
  switching,
  switchDisabled,
  appRunning = false,
  warmingUp,
  warmupDisabled,
  masked = false,
  onToggleMask,
  automaticReset,
  autoWarmupSaving = false,
  autoWarmupEnabled = false,
  autoWarmupManagedByAll = false,
  autoWarmupLabel,
  onToggleAutoWarmup,
  compact = false,
}: AccountCardProps) {
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(
    account.usage && !account.usage.error ? new Date() : null
  );
  const [isEditing, setIsEditing] = useState(false);
  const [editName, setEditName] = useState(account.name);
  const [codexResetCredits, setResetCredits] = useState<AccountResetCredits | null>(null);
  const [resetCreditsError, setResetCreditsError] = useState(false);
  const [resetCreditsFailures, setResetCreditsFailures] = useState(0);
  const [resetCreditsLoading, setResetCreditsLoading] = useState(false);
  const [statsOpen, setStatsOpen] = useState<boolean>(() => {
    if (compact) return false;
    if (typeof window === "undefined") return account.is_active;
    try {
      const stored = window.localStorage.getItem(
        `${USAGE_STATS_OPEN_STORAGE_KEY_PREFIX}${account.id}`
      );
      if (stored !== null) return stored === "1";
    } catch {
      // Fall back to default.
    }
    return account.is_active;
  });
  const inputRef = useRef<HTMLInputElement>(null);
  const resetRequestSeq = useRef(0);
  const statsTitle = useId();
  const metadataTitle = useId();
  const [metadataOpen, setMetadataOpen] = useState(false);
  const actionsPadding = compact ? "h-7 px-1.5 text-xs" : "px-3 py-2 text-sm";
  const primaryPadding = compact ? "min-w-0 px-1.5 py-1 text-xs" : "px-2 py-2 text-sm sm:px-4";

  const toggleStatsOpen = () => {
    setStatsOpen((prev) => {
      const next = !prev;
      try {
        if (!compact) window.localStorage.setItem(
          `${USAGE_STATS_OPEN_STORAGE_KEY_PREFIX}${account.id}`,
          next ? "1" : "0"
        );
      } catch {
        // Ignore storage errors; stats still toggle for the current session.
      }
      return next;
    });
  };

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isEditing]);

  useEffect(() => {
    if (account.usage && !account.usage.error) {
      setLastRefresh(new Date());
    }
  }, [account.usage]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await onRefresh?.();
      void loadResetCredits();
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleRename = async () => {
    const trimmed = editName.trim();
    if (trimmed && trimmed !== account.name) {
      try {
        await onRename?.(trimmed);
      } catch {
        setEditName(account.name);
      }
    } else {
      setEditName(account.name);
    }
    setIsEditing(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      handleRename();
    } else if (e.key === "Escape") {
      setEditName(account.name);
      setIsEditing(false);
    }
  };

  const planDisplay = account.plan_type
    ? account.plan_type.charAt(0).toUpperCase() + account.plan_type.slice(1)
    : account.auth_mode === "api_key"
      ? "API Key"
      : t("Unknown");

  const planColors: Record<string, string> = {
    max: "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-900/30 dark:text-purple-300 dark:border-purple-700",
    pro: "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-900/30 dark:text-indigo-300 dark:border-indigo-700",
    plus: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-700",
    team: "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-300 dark:border-blue-700",
    enterprise: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-700",
    free: "bg-gray-50 text-gray-600 border-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-700",
    api_key: "bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-900/30 dark:text-orange-300 dark:border-orange-700",
  };

  const planKey = account.plan_type?.toLowerCase() || (account.auth_mode ? "api_key" : "free");
  // "max 20x" has the color of "max"
  const planColorClass = planColors[planKey.split(" ")[0]] || planColors.free;
  const showSubscriptionStatus =
    account.auth_mode === "chat_g_p_t" && account.plan_type?.toLowerCase() !== "free";
  const subscriptionStatus = getSubscriptionStatus(account.subscription_expires_at);
  const resetCredits = codexResetCredits ?? account.usage?.reset_credits ?? null;
  const warmupStatus = autoWarmupLabel ?? (autoWarmupEnabled ? t("on") : t("off"));
  const showResetMenu = getResetCreditsDisplayCount(resetCredits) > 0 || !!automaticReset;
  const resetMenu = showResetMenu && (
    <ResetCreditsMenu
      accountName={masked ? null : account.name}
      automatic={automaticReset}
      resetCredits={resetCredits}
      unverified={resetCreditsError}
      compact={compact}
    />
  );
  const lastReset = automaticReset?.last;
  const previousReset = useRef(lastReset?.at);
  useEffect(() => {
    if (lastReset?.outcome !== "reset" || previousReset.current === lastReset.at) return;
    previousReset.current = lastReset.at;
    void Promise.resolve(onRefresh?.()).catch(() => {});
  }, [lastReset?.at, lastReset?.outcome, onRefresh]);

  const loadResetCredits = useCallback(async () => {
    const requestId = ++resetRequestSeq.current;

    if (account.auth_mode !== "chat_g_p_t") {
      setResetCredits(null);
      setResetCreditsError(false);
      return;
    }

    setResetCreditsLoading(true);
    try {
      const credits = await queueResetCreditsCheck(() =>
        invokeBackend<AccountResetCredits>("get_account_reset_credits", {
          accountId: account.id,
        })
      );
      if (requestId !== resetRequestSeq.current) return;
      setResetCredits(credits);
      setResetCreditsError(false);
      setResetCreditsFailures(0);
    } catch (error) {
      if (requestId !== resetRequestSeq.current) return;
      console.warn("Could not check reset credits:", error);
      // Preserve the last confirmed count rather than implying zero resets.
      setResetCreditsError(true);
      setResetCreditsFailures((failures) => Math.min(failures + 1, 4));
    } finally {
      if (requestId === resetRequestSeq.current) setResetCreditsLoading(false);
    }
  }, [account.auth_mode, account.id]);

  useEffect(() => {
    setResetCredits(null);
    setResetCreditsError(false);
    setResetCreditsFailures(0);

    void loadResetCredits();
    const timer = window.setInterval(() => {
      void loadResetCredits();
    }, RESET_CREDITS_REFRESH_INTERVAL_MS);

    return () => {
      resetRequestSeq.current += 1;
      window.clearInterval(timer);
    };
  }, [loadResetCredits, lastReset?.at, lastReset?.outcome]);

  useEffect(() => {
    if (!resetCreditsError || resetCreditsFailures < 1 || resetCreditsFailures > 3) return;
    // Bound transient retries (5m, 15m, 30m); the ordinary 6h poll still runs.
    const delays = [5, 15, 30] as const;
    const timer = window.setTimeout(
      () => void loadResetCredits(),
      (delays[resetCreditsFailures - 1] ?? 30) * 60 * 1000,
    );
    return () => window.clearTimeout(timer);
  }, [loadResetCredits, resetCreditsError, resetCreditsFailures]);

  return (
    <div
      className={`@container relative rounded-xl border transition-all duration-200 ${compact ? "flex h-full flex-col p-2" : "p-3 sm:p-5"} ${
        isCurrent
          ? "bg-white dark:bg-gray-900 border-emerald-400 shadow-sm"
          : "bg-white dark:bg-gray-900 border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600"
      }`}
    >
      {/* Keep the name and email together. Use the card width, since a
          two-column desktop can have less room per card than a phone. */}
      <div className={compact ? "mb-1.5 min-w-0" : "mb-3 min-w-0"}>
        <div className={`flex min-w-0 flex-wrap items-center gap-x-2 ${compact ? "gap-y-0" : "gap-y-1"}`}>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {isCurrent && (
              <span className="flex h-2 w-2 shrink-0">
                <span className="relative inline-flex h-2 w-2 rounded-full bg-green-500"></span>
              </span>
            )}
            {isEditing ? (
              <input
                ref={inputRef}
                type="text"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                onBlur={handleRename}
                onKeyDown={handleKeyDown}
                className="min-w-0 w-full rounded border border-gray-300 bg-gray-100 px-2 py-0.5 font-semibold text-gray-900 focus:border-gray-500 focus:outline-none dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100 dark:focus:border-gray-500"
              />
            ) : (
              <h3
                className={`min-w-0 flex-1 truncate font-semibold text-gray-900 dark:text-gray-100 ${compact ? "text-sm" : ""} ${onRename && !masked ? "cursor-pointer hover:text-gray-600 dark:hover:text-gray-300" : ""}`}
                onClick={() => {
                  if (masked || !onRename) return;
                  setEditName(account.name);
                  setIsEditing(true);
                }}
                title={masked ? undefined : onRename ? `${account.name} — ${t("click to rename")}` : account.name}
              >
                <BlurredText blur={masked}>{account.name}</BlurredText>
              </h3>
            )}
          </div>

          <div className={`flex shrink-0 items-center justify-end ${compact ? "gap-0.5" : "gap-2"}`}>
            {account.auth_mode === "chat_g_p_t" && <WeeklyResetBadge usage={account.usage} />}
            {/* Refresh */}
            {onRefresh && <button
              onClick={handleRefresh}
              disabled={isRefreshing || refreshDisabled}
              className="p-1 text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 transition-colors disabled:opacity-50"
              title={t("Refresh usage")}
            >
              <span className={`inline-block h-4 w-4 text-base leading-none ${isRefreshing || account.usageLoading ? "animate-spin" : ""}`}>↻</span>
            </button>}
            {/* Eye toggle */}
            {onToggleMask && (
              <button
                onClick={onToggleMask}
                className="p-1 text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
                title={masked ? t("Show info") : t("Hide info")}
              >
                <MaskIcon masked={masked} />
              </button>
            )}
            {/* Plan badge */}
            {showPlan && <span
              className={`${compact ? "px-1.5 text-[11px]" : "px-2.5 py-1 text-xs"} font-medium rounded-full border ${planColorClass}`}
            >
              {planDisplay}
            </span>}
            {compact && resetMenu}
            {compact && metadata && <button type="button" onClick={() => setMetadataOpen(true)} aria-haspopup="dialog"
              className="p-1 text-gray-400 transition-colors hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300"
              title={t("Account details")} aria-label={t("Account details")}>
              <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
                <circle cx="8" cy="8" r="6" />
                <path d="M8 7.5v3.5M8 5v.5" strokeLinecap="round" />
              </svg>
            </button>}
          </div>

          {!compact && resetMenu && (
            <div className="order-last flex min-w-0 max-w-full basis-full justify-end @min-[32rem]:order-none @min-[32rem]:max-w-1/2 @min-[32rem]:basis-auto">
              {resetMenu}
            </div>
          )}
          {account.email && (!compact || account.email !== account.name) && (
            <p className={`min-w-0 basis-full truncate ${compact ? "text-xs" : "text-sm"} text-gray-500 dark:text-gray-400`} title={masked ? undefined : account.email}>
              <BlurredText blur={masked}>{account.email}</BlurredText>
            </p>
          )}
        </div>
        {(details || (!compact && metadata)) && (
          <div className="mt-1 space-y-0.5 text-xs text-gray-500 dark:text-gray-400">
            {!compact && metadata}
            {details}
          </div>
        )}
        {resetCreditsError && (
          <button
            type="button"
            onClick={() => void loadResetCredits()}
            disabled={resetCreditsLoading}
            title={t("Reset credits could not be checked. Your reset count may be out of date.")}
            className="mt-1 text-[11px] text-amber-700 underline decoration-dotted disabled:opacity-50 dark:text-amber-300"
          >
            {resetCreditsLoading ? t("Checking resets…") : t("Resets not verified · Retry")}
          </button>
        )}
      </div>

      {/* A rejected saved login gets one explanation and a direct action. */}
      {account.auth_mode === "chat_g_p_t" && onRelogin && needsRelogin(account.usage?.error) ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
          <span role="status" className="min-w-0 flex-[1_1_12rem]">{t("Your session in Switcher expired. Other apps may still be signed in.")}</span>
          <button
            onClick={onRelogin}
            disabled={switching || switchDisabled}
            className="rounded-lg border border-amber-300 px-3 py-1.5 font-medium hover:bg-amber-100 dark:border-amber-700 dark:hover:bg-amber-900/40 disabled:opacity-50"
          >
            {t("Sign in again")}
          </button>
        </div>
      ) : (
        <div className={compact ? "mb-1.5" : "mb-3"}>
          {usagePlaceholder && !account.usage && !account.usageLoading ? (
            <p className="py-1 text-xs italic text-gray-500 dark:text-gray-400">{usagePlaceholder}</p>
          ) : <UsageBar
            usage={account.usage}
            loading={isRefreshing || account.usageLoading}
            isProvider={!account.auth_mode}
            compact={compact}
            savedReading={appName === "Antigravity"}
          />}
        </div>
      )}

      {/* Last refresh time */}
      <div className={`flex flex-wrap items-center justify-between ${compact ? "mb-1 gap-x-1 text-[11px]" : "mb-3 gap-2 text-xs"}`}>
        <div className="text-gray-500 dark:text-gray-400">
          {t("Last updated: {0}", formatLastRefresh(usageReadAt === undefined ? lastRefresh : usageReadAt === null ? null : new Date(usageReadAt * 1000)))}
        </div>
        {showSubscriptionStatus && (
          <div className={`text-right ${subscriptionStatus.className}`}>
            {subscriptionStatus.label}
          </div>
        )}
      </div>

      {/* Actions */}
      <div className={compact ? "mt-auto flex flex-wrap items-stretch gap-1 pt-1.5" : "flex flex-wrap gap-1.5 sm:gap-2 mt-3 max-[380px]:[&>button]:px-2"}>
        {account.is_active ? (
          <button
            disabled
            className={`${primaryPadding} flex-1 whitespace-nowrap font-medium rounded-lg bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400 border border-gray-200 dark:border-gray-700 cursor-default`}
          >
            {t("✓ Active")}
          </button>
        ) : (
          <button
            onClick={onSwitch}
            disabled={switching || switchDisabled || needsSignIn}
            className={`${primaryPadding} flex-1 flex items-center justify-center gap-1.5 font-medium rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
              appRunning
                ? "bg-blue-100 hover:bg-blue-200 dark:bg-blue-900/30 dark:hover:bg-blue-900/50 text-blue-800 dark:text-blue-300"
                : "bg-gray-900 hover:bg-gray-800 dark:bg-gray-100 dark:hover:bg-gray-200 text-white dark:text-gray-900"
            }`}
            title={
              needsSignIn
                ? t("Sign in to this account once in {0}, then it can be switched to", appName)
                : appRunning
                  ? t("Close and switch account")
                  : undefined
            }
          >
            {appRunning && !switching && !compact && (
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01M10.3 3.9 1.8 18.1A2 2 0 003.5 21h17a2 2 0 001.7-2.9L13.7 3.9a2 2 0 00-3.4 0Z" />
              </svg>
            )}
            {switching ? t("Switching...") : needsSignIn ? t("Sign-in needed") : switchLabel}
          </button>
        )}
        {onWarmup && <button
          onClick={() => {
            void onWarmup();
          }}
          disabled={warmingUp || warmupDisabled}
          className={`${actionsPadding} rounded-lg transition-colors disabled:opacity-50 ${
            warmingUp
              ? "bg-amber-100 dark:bg-amber-900/30 text-amber-500 dark:text-amber-300"
              : "bg-amber-50 dark:bg-amber-900/20 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-amber-700 dark:text-amber-300"
          }`}
          title={warmingUp ? t("Sending warm-up request...") : t("Send minimal warm-up request")}
        >
          ⚡
        </button>}
        {onToggleAutoWarmup && (
          <button
            onClick={onToggleAutoWarmup}
            aria-pressed={autoWarmupEnabled}
            aria-label={t("Auto warm-up, {0}", warmupStatus)}
            disabled={autoWarmupManagedByAll || autoWarmupSaving}
            className={`${compact ? "h-7 px-1.5" : "px-2 py-2"} text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
              autoWarmupEnabled
                ? "bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300"
                : "bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300"
            } disabled:opacity-60`}
            title={
              autoWarmupManagedByAll
                ? t("Auto warm-up is enabled for all accounts")
                : autoWarmupEnabled
                  ? t("Disable auto warm-up for this account")
                : t("Enable auto warm-up for this account")
            }
          >
            {compact ? <span aria-hidden="true">♻</span> : <span className="flex items-center gap-1">
              <span className="@min-[24rem]:hidden">{t("Auto")}</span>
              <span className="hidden @min-[24rem]:inline">{t("Auto warm-up")}</span>
              <span>{warmupStatus}</span>
            </span>}
          </button>
        )}
        {account.auth_mode && (
          <button
            onClick={toggleStatsOpen}
            className={`${actionsPadding} rounded-lg transition-colors ${
              statsOpen
                ? "bg-indigo-50 dark:bg-indigo-900/20 hover:bg-indigo-100 dark:hover:bg-indigo-900/40 text-indigo-600 dark:text-indigo-300"
                : "bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300"
            }`}
            title={statsOpen ? t("Hide usage statistics") : t("Show usage statistics")}
          >
            <svg
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M4 19V5" strokeLinecap="round" />
              <path d="M4 19h16" strokeLinecap="round" />
              <path d="M8 15l3-4 3 2 4-6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
        {onDelete && <button
          onClick={onDelete}
          disabled={deleteDisabled}
          className={`${actionsPadding} rounded-lg transition-colors disabled:opacity-50 ${deleteArmed
            ? "bg-red-600 text-white hover:bg-red-700" : "bg-red-50 dark:bg-red-900/20 hover:bg-red-100 dark:hover:bg-red-900/40 text-red-600 dark:text-red-300"}`}
          title={t("Remove account")}
        >
          ✕
        </button>}
      </div>

      {compact && metadata && metadataOpen && (
        <Modal labelledBy={metadataTitle} onCancel={() => setMetadataOpen(false)}>
          <div className="space-y-3 p-4 text-sm">
            <h2 id={metadataTitle} className="font-semibold">{t("Account details")}</h2>
            <p className="break-all font-medium"><BlurredText blur={masked}>{account.name}</BlurredText></p>
            <div className="space-y-1 text-gray-600 dark:text-gray-300">{metadata}</div>
            <div className="flex justify-end">
              <button type="button" className="rounded-lg bg-gray-100 px-3 py-1.5 dark:bg-gray-800" onClick={() => setMetadataOpen(false)}>{t("Done")}</button>
            </div>
          </div>
        </Modal>
      )}
      {account.auth_mode && compact && statsOpen && (
        <Modal labelledBy={statsTitle} wide onCancel={() => setStatsOpen(false)}>
          <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto p-4">
            <div className="flex items-center justify-between gap-3">
              <h2 id={statsTitle} className="font-semibold">{t("Activity insights")}</h2>
              <button type="button" className="rounded-lg bg-gray-100 px-3 py-1.5 text-sm dark:bg-gray-800" onClick={() => setStatsOpen(false)}>{t("Done")}</button>
            </div>
            <AccountUsageStats accountId={account.id} enabled={account.auth_mode === "chat_g_p_t"} open usage={account.usage} usageLoading={account.usageLoading} />
          </div>
        </Modal>
      )}
      {account.auth_mode && !compact && (
        <AccountUsageStats
          accountId={account.id}
          enabled={account.auth_mode === "chat_g_p_t"}
          open={statsOpen}
          usage={account.usage}
          usageLoading={account.usageLoading}
        />
      )}
    </div>
  );
}
