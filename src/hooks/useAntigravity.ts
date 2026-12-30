import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import type { AntigravityAuto, AntigravityProfileAction, AntigravityProfiles, AntigravityProfileScan, AntigravityProfileScanProgress, AntigravityQuota, AntigravityWarmup, ProviderProcessInfo } from "../types";
import {
  markAntigravityUsageRead,
  describeAntigravityWarmup,
  nextAntigravityProfile,
  readTimedEmail,
  writeTimedEmail,
} from "../lib/antigravity";
import { invokeBackend, isTauriRuntime } from "../lib/platform";
import { useProviderTimedWarmup } from "./useProviderTimedWarmup";

const PROCESS_INTERVAL_MS = 5_000;
const MANUAL_WARMUP = "ai-switcher-antigravity-manual-warmup";
const AUTO_SWITCH = "ai-switcher-antigravity-auto-switch";
const PROFILE_CHECK_INTERVAL = 15_000;
const SWITCH_INTERVAL_MS = 60_000;
const SWITCH_COOLDOWN_MS = 5 * SWITCH_INTERVAL_MS;

const formatError = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function useAntigravity(
  isActive: boolean,
  canCloseApp: boolean,
  showToast: (message: string, isError?: boolean) => void
) {
  const [isInstalled, setIsInstalled] = useState<boolean | null>(null);
  const [standaloneQuota, setStandaloneQuota] = useState<AntigravityQuota | null>(null);
  const [auto, setAuto] = useState<AntigravityAuto | null>(null);
  const [running, setRunning] = useState<"quota" | "warmup" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [processInfo, setProcessInfo] = useState<ProviderProcessInfo | null>(null);
  const isRunningRef = useRef(false);
  const [profiles, setProfiles] = useState<AntigravityProfiles | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileBusy, setProfileBusy] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanStopping, setScanStopping] = useState(false);
  const [scanProgress, setScanProgress] = useState<AntigravityProfileScanProgress | null>(null);
  const [scanResult, setScanResult] = useState<AntigravityProfileScan | null>(null);
  const [scanErrors, setScanErrors] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [manualWarmup, setManualWarmup] = useState(() => localStorage.getItem(MANUAL_WARMUP) !== "off");
  const [autoSwitch, setAutoSwitch] = useState(() => localStorage.getItem(AUTO_SWITCH) === "on");
  const changingProfile = useRef(false);
  const profileRequest = useRef(0);
  const [scanReadings, setScanReadings] = useState<ReadonlyMap<string, AntigravityQuota>>(() => new Map());
  const lastSwitchAttempt = useRef(0);
  const supportsProfiles = isTauriRuntime() && /Linux/i.test(navigator.userAgent);

  const profileReadings = new Map(Object.entries(profiles?.quota_readings ?? {}));
  if (scanBusy) {
    for (const [name, reading] of scanReadings) profileReadings.set(name, reading);
  }
  const activeProfile = profiles?.active[0];
  const quota = activeProfile ? profileReadings.get(activeProfile) ?? null : standaloneQuota;

  const refreshProfiles = useCallback(async () => {
    if (changingProfile.current) return;
    const request = ++profileRequest.current;
    try {
      const current = await invokeBackend<AntigravityProfiles>("antigravity_list_profiles");
      if (request !== profileRequest.current) return;
      setProfiles(current);
      return current;
    } catch (error) {
      if (request === profileRequest.current) setProfileError(formatError(error));
    }
  }, []);

  useEffect(() => {
    if ((!isActive && !autoSwitch) || !supportsProfiles) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void refreshProfiles();
    };
    refresh();
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, PROFILE_CHECK_INTERVAL);
    return () => {
      window.removeEventListener("focus", refresh);
      window.clearInterval(timer);
    };
  }, [autoSwitch, isActive, refreshProfiles, supportsProfiles]);

  const checkInstalled = useCallback(
    () =>
      invokeBackend<boolean>("antigravity_is_installed")
        .then(setIsInstalled)
        .catch((err) => setError(formatError(err))),
    []
  );

  const changeAuto = useCallback(
    (change: { enabled?: boolean; withPartner?: boolean; email?: string | null } = {}) =>
      invokeBackend<AntigravityAuto>("antigravity_auto", change)
        .then(setAuto)
        .catch((err) => setError(formatError(err))),
    []
  );

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void checkInstalled();
    void changeAuto();
  }, [changeAuto, checkInstalled]);

  const clearScanErrors = useCallback((names: string[]) => {
    setScanErrors(previous => {
      if (!names.some(name => previous.has(name))) return previous;
      const next = new Map(previous);
      for (const name of names) next.delete(name);
      return next;
    });
  }, []);

  const checkAllProfiles = useCallback(async () => {
    if (changingProfile.current || isRunningRef.current) return;
    changingProfile.current = true;
    ++profileRequest.current;
    setScanBusy(true);
    setProfileBusy(true);
    setProfileError(null);
    setScanResult(null);
    setScanProgress(null);
    setScanErrors(new Map());
    setError(null);
    setScanReadings(new Map());
    let unlisten: (() => void) | undefined;
    try {
      const { listen } = await import("@tauri-apps/api/event");
      unlisten = await listen<AntigravityProfileScanProgress>("antigravity-profile-scan-progress", ({ payload }) => {
        const { profile, reading, error } = payload;
        if (reading) setScanReadings(previous => new Map(previous).set(profile, reading));
        if (error) setScanErrors(previous => new Map(previous).set(profile, error));
        setScanProgress(payload);
      });
      const result = await invokeBackend<AntigravityProfileScan>("antigravity_check_all_profiles");
      setProfiles(result.profiles);
      setScanResult(result);
      setScanErrors(new Map(result.errors.map(({ profile, message }) => [profile, message])));
      if (result.readings.length) markAntigravityUsageRead();
    } catch (error) {
      setProfileError(formatError(error));
    } finally {
      unlisten?.();
      changingProfile.current = false;
      lastSwitchAttempt.current = Date.now();
      setScanBusy(false);
      setScanStopping(false);
      setProfileBusy(false);
      void refreshProfiles();
    }
  }, [refreshProfiles]);

  const stopProfileCheck = async () => {
    setScanStopping(true);
    try {
      await invokeBackend("antigravity_stop_profile_check");
    } catch (error) {
      setProfileError(formatError(error));
      setScanStopping(false);
    }
  };

  const changeProfile = useCallback(async (action: AntigravityProfileAction) => {
    if (changingProfile.current || isRunningRef.current) return false;
    changingProfile.current = true;
    ++profileRequest.current;
    setProfileBusy(true);
    setProfileError(null);
    if (action.kind !== "remove") {
      setError(null);
      setStandaloneQuota(null);
    }
    try {
      const current = await invokeBackend<AntigravityProfiles>("antigravity_change_profile", { action });
      setProfiles(current);
      if (action.kind === "recover" || action.kind === "keep_current") {
        setScanResult(null);
        return true;
      }
      if (current.quota_error) {
        if (action.kind === "remove") setProfileError(current.quota_error);
        else setError(current.quota_error);
      }
      if (action.kind === "remove") {
        clearScanErrors([action.name]);
        setScanResult(result => result && ({
          ...result,
          readings: result.readings.filter(reading => reading.profile !== action.name),
          errors: result.errors.filter(error => error.profile !== action.name),
        }));
        showToast(t("Account removed."));
        return true;
      }
      if (action.kind === "add") {
        showToast(t("Sign in to Antigravity, then save the current account as a profile."));
        return true;
      }
      if ((action.kind === "switch" || action.kind === "auto_switch") && !current.quota_error) {
        clearScanErrors(current.active);
        if (current.active.some(name => current.quota_readings?.[name])) markAntigravityUsageRead();
      }
      if (action.kind === "auto_switch") {
        const verified = !current.quota_error && current.active.includes(action.name)
          && !Object.prototype.hasOwnProperty.call(current.quota_failures ?? {}, action.name)
          && !!current.quota_readings?.[action.name];
        showToast(verified ? t("Antigravity switched to the next profile with available Gemini quota.")
          : t("Could not confirm the new profile and its limits."), !verified);
      }
      return true;
    } catch (error) {
      setProfileError(formatError(error));
      return false;
    } finally {
      changingProfile.current = false;
      setProfileBusy(false);
      void refreshProfiles();
    }
  }, [clearScanErrors, refreshProfiles, showToast]);

  const run = useCallback(
    async (kind: "quota" | "warmup", warmup?: { email: string; withPartner: boolean }) => {
      if (isRunningRef.current || changingProfile.current) return;
      isRunningRef.current = true;
      setRunning(kind);
      setError(null);
      try {
        if (kind === "quota") {
          const read = await invokeBackend<AntigravityQuota>("antigravity_read_quota", { isAsked: true });
          markAntigravityUsageRead();
          if (supportsProfiles) {
            const current = await refreshProfiles();
            if (current?.active.length) {
              clearScanErrors(current.active.filter(name => current.quota_readings?.[name]?.read_at === read.read_at));
            } else if (current) {
              setStandaloneQuota(read);
            }
          } else {
            setStandaloneQuota(read);
          }
        } else {
          const result = await invokeBackend<AntigravityWarmup>("antigravity_warmup", warmup);
          const { message, isProblem } = describeAntigravityWarmup(result, t);
          showToast(message, isProblem);
        }
      } catch (err) {
        setError(formatError(err));
        if (kind === "quota" && supportsProfiles) void refreshProfiles();
      } finally {
        isRunningRef.current = false;
        setRunning(null);
      }
    },
    [clearScanErrors, refreshProfiles, showToast, supportsProfiles]
  );

  useEffect(() => {
    if (!autoSwitch || !isInstalled || !supportsProfiles) return;
    let active = true;
    let checking = false;
    const available = () => active && !changingProfile.current && !isRunningRef.current &&
      Date.now() - lastSwitchAttempt.current >= SWITCH_COOLDOWN_MS;
    const check = async () => {
      if (checking || !available()) return;
      checking = true;
      try {
        const before = await refreshProfiles();
        const from = before?.active[0];
        if (!available() || !from || !before?.desktop_available || before.recovery_pending) return;
        // Automatic switching uses its own live readings and leaves the cards as last checked.
        const live = await invokeBackend<AntigravityQuota>("antigravity_read_quota", { isAsked: false });
        const current = await refreshProfiles();
        if (!available() || current?.active[0] !== from || current.recovery_pending) return;
        const seen = new Map(Object.entries(current.quota_readings ?? {}));
        seen.set(from, live);
        const next = nextAntigravityProfile(current.names, current.active, seen, Date.now() / 1000, current.quota_failures);
        if (next) {
          lastSwitchAttempt.current = Date.now();
          void changeProfile({ kind: "auto_switch", name: next, from });
        }
      } catch {
        // An unavailable live reading must not trigger an automatic switch.
      } finally {
        checking = false;
      }
    };
    const timerId = window.setInterval(() => void check(), SWITCH_INTERVAL_MS);
    return () => { active = false; window.clearInterval(timerId); };
  }, [autoSwitch, changeProfile, isInstalled, refreshProfiles, supportsProfiles]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let isGone = false;
    const stops: (() => void)[] = [];
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const keep = (stop: () => void) => {
        if (isGone) stop();
        else stops.push(stop);
      };
      keep(await listen<AntigravityAuto>("antigravity-auto-changed", ({ payload }) => setAuto(payload)));
      keep(
        await listen<{ done: AntigravityWarmup | null }>(
          "antigravity-auto-finished",
          ({ payload: { done } }) => {
            void changeAuto();
            // It failed: the reason comes with the settings
            if (!done || changingProfile.current) return;
            const isSent = done.groups.some(
              ({ outcome }) => outcome !== "already_open" && outcome !== "skipped"
            );
            if (isSent) {
              const { message, isProblem } = describeAntigravityWarmup(done, t);
              showToast(t("Auto warm-up, {0}", message), isProblem);
            }
          }
        )
      );
    });
    return () => {
      isGone = true;
      stops.forEach((stop) => stop());
    };
  }, [changeAuto, showToast]);

  const isAutoElsewhere = !!auto?.enabled && !!quota?.email && auto.email !== quota.email;
  const warmsPartner = !!quota?.email && auto?.partner_email === quota.email;

  const warmUpOnTime = useCallback(async () => {
    if (changingProfile.current) return;
    const email = readTimedEmail();
    if (!email) return;
    try {
      const result = await invokeBackend<AntigravityWarmup>("antigravity_warmup_on_time", { email });
      if (result.groups.length === 0) {
        showToast(t("Timed Antigravity warm-up skipped: another account is signed in now"), true);
        return;
      }
      const { message, isProblem } = describeAntigravityWarmup(result, t);
      showToast(t("Timed warm-up, {0}", message), isProblem);
    } catch (err) {
      showToast(t("Timed Antigravity warm-up failed: {0}", formatError(err)), true);
    }
  }, [showToast]);
  const timer = useProviderTimedWarmup("antigravity", warmUpOnTime);
  const setTimerEnabled = (enabled: boolean) => {
    if (enabled && !quota?.email) {
      showToast(t("Read the usage first, so that the timer knows the account"), true);
      return;
    }
    if (enabled) writeTimedEmail(quota?.email ?? "");
    // One that is waiting for its turn must not send any more
    else void invokeBackend("antigravity_stop_timed").catch((err) => setError(formatError(err)));
    timer.setEnabled(enabled);
  };

  const checkProcesses = useCallback(async () => {
    try {
      const info = await invokeBackend<ProviderProcessInfo>("antigravity_check_processes");
      setProcessInfo(info);
      return info;
    } catch (err) {
      console.error("Failed to check Antigravity processes:", err);
      setProcessInfo(null);
      return null;
    }
  }, []);
  useEffect(() => {
    if (!isActive || !canCloseApp || !isTauriRuntime()) return;
    void checkProcesses();
    const interval = window.setInterval(() => void checkProcesses(), PROCESS_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [canCloseApp, checkProcesses, isActive]);

  return {
    isInstalled,
    checkInstalled,
    quota,
    auto,
    changeAuto,
    running,
    error,
    isAutoElsewhere,
    warmsPartner,
    readQuota: () => void run("quota"),
    warmUp: () => {
      if (quota?.email) void run("warmup", { email: quota.email, withPartner: warmsPartner });
    },
    toggleAuto: () => void changeAuto({ enabled: !auto?.enabled, email: quota?.email }),
    canToggleAuto: !!auto && (auto.enabled || !!quota?.email),
    timer: { ...timer, setEnabled: setTimerEnabled },
    processInfo,
    checkProcesses,
    supportsProfiles,
    profiles,
    profileReadings,
    profileError,
    profileBusy,
    refreshProfiles,
    changeProfile,
    checkAllProfiles,
    stopProfileCheck,
    scanBusy,
    scanStopping,
    scanProgress,
    scanResult,
    scanErrors,
    manualWarmup,
    autoSwitch,
    setAutoSwitch: (enabled: boolean) => {
      localStorage.setItem(AUTO_SWITCH, enabled ? "on" : "off");
      setAutoSwitch(enabled);
    },
    setManualWarmup: (enabled: boolean) => {
      localStorage.setItem(MANUAL_WARMUP, enabled ? "on" : "off");
      setManualWarmup(enabled);
    },
  };
}
