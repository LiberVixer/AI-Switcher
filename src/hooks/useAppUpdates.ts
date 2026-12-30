import { failedCheck, updateDue, type UpdateCheck as Check } from "../lib/updateSchedule";
import { useCallback, useEffect, useRef, useState } from "react";
import { appVersion } from "../lib/buildInfo";
import { invokeBackend, isTauriRuntime } from "../lib/platform";

const DAILY = "ai-switcher-daily-updates";
const LAST_CHECK = "ai-switcher-update-result";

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
    let next: Check;
    try {
      const available = await invokeBackend<string | null>("check_app_update");
      const at = Date.now();
      next = { at, current: appVersion, available, lastSuccess: at };
    } catch (error) {
      next = failedCheck(result, appVersion, Date.now(), String(error));
    } finally {
      setHidden(false);
      setPhase("idle");
      busy.current = false;
    }
    setResult(next);
    try { localStorage.setItem(LAST_CHECK, JSON.stringify(next)); } catch { /* Retry in memory. */ }
  }, [supported, result]);

  useEffect(() => {
    if (!supported || !daily || phase !== "idle") return;
    const whenDue = () => {
      if (updateDue(result, Date.now())) void check();
    };
    const online = () => { if (result?.error) void check(); else whenDue(); };
    whenDue();
    const timer = window.setInterval(whenDue, 60_000);
    window.addEventListener("focus", whenDue);
    window.addEventListener("online", online);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", whenDue);
      window.removeEventListener("online", online);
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
    error: installError ?? (phase === "installed" ? undefined : result?.error),
    showBanner: supported && !hidden && !!result?.available,
    hide: () => setHidden(true),
    changeDaily: (value: boolean) => {
      localStorage.setItem(DAILY, value ? "on" : "off");
      setDaily(value);
    },
  };
}
