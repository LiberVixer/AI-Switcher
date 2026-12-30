import { useCallback, useEffect, useRef, useState } from "react";
import { appVersion } from "../lib/buildInfo";
import { invokeBackend, isTauriRuntime } from "../lib/platform";

const DAILY = "ai-switcher-daily-updates";
const LAST_CHECK = "ai-switcher-update-result";
const DAY = 24 * 60 * 60 * 1000;

interface Check {
  at: number;
  current: string;
  available: string | null;
  error?: string;
}

function previousCheck(): Check | null {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_CHECK) ?? "null");
    if (saved?.current === appVersion && Number.isFinite(saved.at) &&
        (saved.available === null || typeof saved.available === "string")) return saved;
  } catch {
    // A missing or unreadable record is due for a new check.
  }
  return null;
}

export function useAppUpdates() {
  const supported = isTauriRuntime() && /Linux/i.test(navigator.userAgent);
  const [daily, setDaily] = useState(() => localStorage.getItem(DAILY) !== "off");
  const [result, setResult] = useState(previousCheck);
  const [phase, setPhase] = useState<"idle" | "checking" | "installing" | "installed">("idle");
  const [installError, setInstallError] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);
  const busy = useRef(false);

  const check = useCallback(async () => {
    if (!supported || busy.current) return;
    busy.current = true;
    setPhase("checking");
    setInstallError(null);
    const next: Check = { at: Date.now(), current: appVersion, available: null };
    try {
      next.available = await invokeBackend<string | null>("check_app_update");
    } catch (error) {
      next.error = String(error);
    } finally {
      setResult(next);
      setHidden(false);
      setPhase("idle");
      busy.current = false;
    }
    localStorage.setItem(LAST_CHECK, JSON.stringify(next));
  }, [supported]);

  useEffect(() => {
    if (!supported || !daily || phase !== "idle") return;
    const whenDue = () => {
      const elapsed = Date.now() - (result?.at ?? 0);
      if (elapsed < 0 || elapsed >= DAY) void check();
    };
    whenDue();
    const timer = window.setInterval(whenDue, 60_000);
    window.addEventListener("focus", whenDue);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", whenDue);
    };
  }, [check, daily, phase, result, supported]);

  const install = async () => {
    if (!result?.available || busy.current) return;
    busy.current = true;
    setInstallError(null);
    setPhase("installing");
    try {
      await invokeBackend("install_app_update", { version: result.available });
      setPhase("installed");
    } catch (error) {
      setInstallError(String(error));
      setPhase("idle");
    } finally {
      busy.current = false;
    }
  };

  const restart = async () => {
    try {
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch {
      setInstallError("Restart AI Switcher manually to apply the update.");
    }
  };

  return {
    supported, daily, result, phase, check, install, restart,
    error: installError ?? result?.error,
    showBanner: supported && !hidden && !!result?.available,
    hide: () => setHidden(true),
    changeDaily: (value: boolean) => {
      localStorage.setItem(DAILY, value ? "on" : "off");
      setDaily(value);
    },
  };
}
