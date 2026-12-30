import { languageOptionName, setLanguage, t, useLanguage } from "../i18n";
import { appVersion, codexSwitcherBase } from "../lib/buildInfo";
import { setClockFormat, useClockFormat } from "../lib/clockFormat";
import { languages, preference } from "../i18n/locale";
import { useCallback, useEffect, useRef, useState } from "react";
import { KEEP_MINIMIZED_STORAGE_KEY, readKeepMinimized, type DesktopReopenPreference } from "../lib/desktopReopen";
import type { CodexClosePreference } from "../lib/codexClosePreference";
import type { useCodexClosePreference } from "../hooks/useCodexClosePreference";
import type { useDesktopReopen } from "../hooks/useDesktopReopen";
import type { useAntigravity } from "../hooks/useAntigravity";
import { formatScheduleTime } from "../lib/clockFormat";
import { normalizeTimedWarmupTimes } from "../lib/autoWarmup";
import { Modal } from "./Modal";
import { AntigravityBackups } from "./AntigravityBackups";
import { AppUpdates } from "./AppUpdates";
import type { useAppUpdates } from "../hooks/useAppUpdates";
import { readCarryChats, writeCarryChats } from "../lib/claudeChats";
import { invokeBackend, isTauriRuntime } from "../lib/platform";
import { PROVIDER_LABELS } from "../lib/providers";
import { hasTrayAppChoice, toggleTrayApp, type TrayTitle } from "../lib/trayTitle";
import type { DockDisplayMode, ProviderTab } from "../types";

type TrayDisplayMode = "icon_and_session" | "active_usage_text" | "hidden";
type DisplayUpdateError = "launch" | "minimized" | "display";
interface DisplaySettings {
  launch_at_login: boolean | null;
  start_minimized: boolean;
  tray_display_mode: TrayDisplayMode;
  dock_display_mode: DockDisplayMode | null;
  tray_title: TrayTitle | null;
  tray_apps: ProviderTab[];
}

interface CloseChoices {
  close: ReturnType<typeof useCodexClosePreference>;
  reopen: ReturnType<typeof useDesktopReopen>;
}

const SELECT_CLASS_NAME = "h-10 w-full min-w-0 truncate rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 disabled:opacity-50";

const FIELD_GRID = "grid gap-x-5 gap-y-3 min-[500px]:grid-cols-2";
const FIELD_LABEL = "block text-sm font-medium leading-5 text-gray-900 dark:text-gray-100";
const CHECKBOX_LABEL = "flex min-h-6 items-start gap-2 text-sm leading-5 text-gray-900 dark:text-gray-100";
const CHECKBOX = "mt-0.5 h-4 w-4 shrink-0 accent-orange-600";

function SectionHeading({ children }: { children: string }) {
  return (
    <h3 className="text-base font-semibold leading-6 text-gray-900 dark:text-gray-100">
      {children}
    </h3>
  );
}

/** How an app is closed, and whether it opens again if there is a choice. */
function CloseSettings({ appName, choices, savePreference, reopenHint, canFollowCodex = false }: {
  appName: string;
  choices: Pick<CloseChoices, "close"> & Partial<CloseChoices>;
  savePreference: (save: () => void) => void;
  reopenHint?: string;
  canFollowCodex?: boolean;
}) {
  const { close, reopen } = choices;
  const closeId = `${appName.toLowerCase()}-close-preference`;
  const reopenId = `${appName.toLowerCase()}-reopen-preference`;
  return (
    <>
      <div className="space-y-1.5">
        <label htmlFor={closeId} className={FIELD_LABEL}>{t("How to close {0}", appName)}</label>
        <select id={closeId} value={canFollowCodex ? close.saved ?? "" : close.preference} onChange={(event) => savePreference(() => close.savePreference((event.target.value || null) as CodexClosePreference | null))} className={SELECT_CLASS_NAME}>
          {canFollowCodex && <option value="">{t("Same as Codex")}</option>}
          <option value="ask">{t("Ask every time")}</option>
          <option value="graceful">{t("Gracefully close")}</option>
          <option value="force">{t("Force close")}</option>
        </select>
        <p className="text-sm leading-relaxed text-gray-500 dark:text-gray-400">
          {t("A normal close lets {0} finish its work. A forced close can lose unsaved work.", appName)}
        </p>
      </div>
      {reopen && (
        <div className="space-y-1.5">
          <label htmlFor={reopenId} className={FIELD_LABEL}>{t("Reopen {0} after closing", appName)}</label>
          <select id={reopenId} value={canFollowCodex ? reopen.saved ?? "" : reopen.preference} onChange={(event) => savePreference(() => reopen.savePreference((event.target.value || null) as DesktopReopenPreference | null))} className={SELECT_CLASS_NAME}>
            {canFollowCodex && <option value="">{t("Same as Codex")}</option>}
            <option value="ask">{t("Ask every time")}</option>
            <option value="always">{t("Reopen desktop app")}</option>
            <option value="never">{t("Keep closed")}</option>
          </select>
          {reopenHint && <p className="text-sm leading-relaxed text-gray-500 dark:text-gray-400">{reopenHint}</p>}
        </div>
      )}
    </>
  );
}

interface SettingsModalProps {
  updates: ReturnType<typeof useAppUpdates>;
  updateBlocked: boolean;
  codex: CloseChoices;
  claude: CloseChoices;
  antigravityClose: CloseChoices["close"];
  antigravity: ReturnType<typeof useAntigravity>;
  savePreference: (save: () => void) => void;
  autoResumeSessions: boolean;
  onAutoResumeSessionsChange: (value: boolean) => void;
  autoSwitchEnabled: boolean;
  onAutoSwitchEnabledChange: (value: boolean) => void;
  onClose: () => void;
}

export function SettingsModal({
  updates,
  updateBlocked,
  codex,
  claude,
  antigravityClose,
  antigravity,
  savePreference,
  autoResumeSessions,
  onAutoResumeSessionsChange,
  autoSwitchEnabled,
  onAutoSwitchEnabledChange,
  onClose,
}: SettingsModalProps) {
  const [settingsTab, setSettingsTab] = useState<"general" | "accounts" | "antigravity">("general");
  const [warmupTime, setWarmupTime] = useState("");
  const language = useLanguage();
  const clockFormat = useClockFormat();
  const languageRequest = useRef(0);
  const [languageError, setLanguageError] = useState(false);
  const [displaySettings, setDisplaySettings] = useState<DisplaySettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<DisplayUpdateError | "read" | null>(null);
  const [keepMinimized, setKeepMinimized] = useState(readKeepMinimized);
  const [minimizedError, setMinimizedError] = useState(false);
  const [carryChats, setCarryChats] = useState(readCarryChats);
  const [carryChatsError, setCarryChatsError] = useState(false);
  const requestId = useRef(0);
  const desktop = isTauriRuntime();
  const canCloseApps = desktop && !/Linux/i.test(navigator.userAgent);
  const tabs = ["general", "accounts", ...(desktop ? ["antigravity" as const] : [])] as const;
  const { auto, timer, manualWarmup, profileBusy } = antigravity;

  const saveKeepMinimized = (enabled: boolean) => {
    try {
      window.localStorage.setItem(KEEP_MINIMIZED_STORAGE_KEY, String(enabled));
      setKeepMinimized(enabled);
      setMinimizedError(false);
    } catch {
      setMinimizedError(true);
    }
  };

  const saveCarryChats = (enabled: boolean) => {
    try {
      writeCarryChats(enabled);
      setCarryChats(enabled);
      setCarryChatsError(false);
    } catch {
      setCarryChatsError(true);
    }
  };

  const loadDisplaySettings = useCallback(async (
    check?: (settings: DisplaySettings) => DisplayUpdateError | null,
  ) => {
    const currentRequest = ++requestId.current;
    try {
      const settings = await invokeBackend<DisplaySettings>("get_display_settings");
      if (currentRequest === requestId.current) {
        setDisplaySettings(settings);
        setError(check?.(settings) ?? null);
      }
    } catch {
      if (currentRequest !== requestId.current) return;
      setDisplaySettings(null);
      setError("read");
    }
  }, []);

  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const stop = await listen("app-settings-changed", () => {
        void loadDisplaySettings();
      });
      if (disposed) stop();
      else {
        unlisten = stop;
        void loadDisplaySettings();
      }
    }).catch(() => {
      if (!disposed) void loadDisplaySettings();
    });
    return () => {
      disposed = true;
      requestId.current += 1;
      unlisten?.();
    };
  }, [desktop, loadDisplaySettings]);

  const changeDisplaySetting = async (command: string, args: Record<string, unknown>) => {
    setSaving(true);
    setError(null);
    try {
      await invokeBackend(command, args);
      // Changing tray visibility can also adjust the Dock mode, and vice versa.
      await loadDisplaySettings();
    } catch {
      // The OS may have applied the change even when verification failed.
      await loadDisplaySettings((actual) => {
        if (command === "set_launch_at_login") {
          return actual.launch_at_login === args.enabled ? null : "launch";
        }
        if (command === "set_start_minimized") {
          return actual.start_minimized === args.enabled ? null : "minimized";
        }
        return "display";
      });
    } finally {
      setSaving(false);
    }
  };

  const trayTitle = displaySettings?.tray_display_mode === "hidden" ? null : displaySettings?.tray_title;
  const changeTrayTitle = (change: Partial<TrayTitle>) =>
    void changeDisplaySetting("set_tray_title", { title: { ...trayTitle, ...change } });

  return (
    <Modal labelledBy="settings-title" wide onCancel={saving ? undefined : onClose}>
      <div className="flex max-h-[min(calc(100dvh-2rem),48rem)] flex-col">
        <div className="shrink-0 border-b border-gray-100 px-5 py-3 dark:border-gray-800 sm:px-6">
          <h2 id="settings-title" className="text-lg font-semibold text-gray-900 dark:text-gray-100">{t("Settings")}</h2>
        </div>
        <div
          role="tablist"
          aria-labelledby="settings-title"
          className="flex shrink-0 gap-1 border-b border-gray-100 px-5 py-2 dark:border-gray-800 sm:px-6"
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const step = event.key === "ArrowLeft" ? -1 : 1;
            const current = tabs.indexOf(settingsTab);
            const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs[tabs.length - 1]
              : tabs[(current + step + tabs.length) % tabs.length];
            event.currentTarget.querySelector<HTMLButtonElement>(`#settings-tab-${next}`)?.focus();
            setSettingsTab(next);
          }}
        >
          {tabs.map((pane) => (
            <button
              key={pane}
              id={`settings-tab-${pane}`}
              type="button"
              role="tab"
              aria-controls={`settings-panel-${pane}`}
              aria-selected={settingsTab === pane}
              tabIndex={settingsTab === pane ? 0 : -1}
              onClick={() => setSettingsTab(pane)}
              className={`min-h-9 flex-1 rounded-lg px-2 py-1.5 text-sm font-medium transition-colors ${settingsTab === pane
                ? "bg-gray-100 text-gray-950 dark:bg-gray-800 dark:text-white"
                : "text-gray-600 hover:bg-gray-50 dark:text-gray-400 dark:hover:bg-gray-800/60"}`}
            >
              {pane === "general" ? t("General Settings") : pane === "accounts" ? t("Accounts") : "Antigravity"}
            </button>
          ))}
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-5 py-4 [overflow-wrap:anywhere] [scrollbar-gutter:stable] sm:px-6" key={settingsTab}>
          <div id="settings-panel-general" role="tabpanel" aria-labelledby="settings-tab-general" hidden={settingsTab !== "general"} className="space-y-5">
            <section className="space-y-3">
              <div className={FIELD_GRID}>
                <div className="min-w-0 space-y-1.5">
                  <label htmlFor="ui-language" className={FIELD_LABEL}>{t("Language")}</label>
                  <select
                    id="ui-language"
                    value={language}
                    className={SELECT_CLASS_NAME}
                    onChange={(event) => {
                      const request = ++languageRequest.current;
                      setLanguageError(false);
                      void setLanguage(preference(event.target.value)).catch(() => {
                        if (request === languageRequest.current) setLanguageError(true);
                      });
                    }}
                  >
                    <option value="system">{desktop ? t("Follow system") : t("Follow browser")}</option>
                    {languages.map(([code, name]) => (
                      <option key={code} value={code}>{languageOptionName(code, name)}</option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0 space-y-1.5">
                  <label htmlFor="clock-format" className={FIELD_LABEL}>{t("Time format")}</label>
                  <select id="clock-format" className={SELECT_CLASS_NAME} value={clockFormat} onChange={(event) => setClockFormat(event.target.value)}>
                    <option value="system">{desktop ? t("Follow system") : t("Follow browser")}</option>
                    <option value="h12">{t("12-hour (1:30 PM)")}</option>
                    <option value="h23">{t("24-hour (13:30)")}</option>
                  </select>
                </div>
              </div>
              {languageError && <p role="alert" className="text-sm text-red-600 dark:text-red-300">{t("Could not save language.")}</p>}
              {desktop && (
                <>
                  {displaySettings ? (
                    <>
                      <div className={FIELD_GRID}>
                        <label className={CHECKBOX_LABEL}>
                          <input
                            type="checkbox"
                            className={CHECKBOX}
                            checked={displaySettings.launch_at_login === true}
                            disabled={saving || displaySettings.launch_at_login === null}
                            aria-describedby={displaySettings.launch_at_login === null || error === "launch" ? "launch-note" : undefined}
                            onChange={event => void changeDisplaySetting("set_launch_at_login", { enabled: event.target.checked })}
                          />
                          <span>{t("Launch at login")}</span>
                        </label>
                        <label className={CHECKBOX_LABEL}>
                          <input
                            type="checkbox"
                            className={CHECKBOX}
                            checked={displaySettings.start_minimized}
                            disabled={saving}
                            aria-describedby={error === "minimized" ? "minimized-note" : undefined}
                            onChange={event => void changeDisplaySetting("set_start_minimized", { enabled: event.target.checked })}
                          />
                          <span>{t("Start minimized to tray")}</span>
                        </label>
                        {displaySettings.launch_at_login === null ? (
                          <p id="launch-note" className="col-span-full text-xs text-amber-800 dark:text-amber-300">
                            {t("Launch at login is unavailable on this system.")}
                          </p>
                        ) : error === "launch" && (
                          <p id="launch-note" role="alert" className="col-span-full text-sm text-red-600 dark:text-red-300">
                            {t("Could not change launch at login. Check your system settings.")}
                          </p>
                        )}
                        {error === "minimized" && (
                          <p id="minimized-note" role="alert" className="col-span-full text-sm text-red-600 dark:text-red-300">
                            {t("Could not save the startup window preference. Try again.")}
                          </p>
                        )}
                        {displaySettings.tray_display_mode === "hidden" && displaySettings.start_minimized && (
                          <p role="status" className="col-span-full text-xs text-gray-600 dark:text-gray-400">
                            {t("When the tray icon is hidden, Switcher opens the main window at startup.")}
                          </p>
                        )}
                      </div>
                      <div className={trayTitle ? FIELD_GRID : undefined}>
                        <div className="min-w-0 space-y-1.5">
                          <label htmlFor="tray-display-mode" className={FIELD_LABEL}>{t("Tray")}</label>
                          <select
                            id="tray-display-mode"
                            value={displaySettings.tray_display_mode}
                            disabled={saving}
                            onChange={(event) => void changeDisplaySetting("set_tray_display_mode", { mode: event.target.value })}
                            className={SELECT_CLASS_NAME}
                          >
                            <option value="icon_and_session">{t("Icon + Usage")}</option>
                            <option value="active_usage_text">{t("Usage Only")}</option>
                            <option value="hidden">{t("Hidden")}</option>
                          </select>
                        </div>
                        {trayTitle && (
                          <div className="min-w-0 space-y-1.5">
                            <label htmlFor="tray-limits" className={FIELD_LABEL}>{t("Limits in the tray")}</label>
                            <select
                              id="tray-limits"
                              value={trayTitle.limits}
                              disabled={saving}
                              onChange={(event) => changeTrayTitle({ limits: event.target.value as TrayTitle["limits"] })}
                              className={SELECT_CLASS_NAME}
                            >
                              <option value="auto">{t("Automatic")}</option>
                              <option value="session">{t("5-hour")}</option>
                              <option value="week">{t("Weekly")}</option>
                              <option value="both">{t("5-hour and weekly")}</option>
                            </select>
                          </div>
                        )}
                      </div>
                      {trayTitle && (
                        <>
                          {hasTrayAppChoice(trayTitle, displaySettings.tray_apps) && (
                            <>
                              <div className="min-w-0 space-y-1.5">
                                <label htmlFor="tray-apps" className={FIELD_LABEL}>{t("Apps in the tray")}</label>
                                <select
                                  id="tray-apps"
                                  value={trayTitle.follows_tab ? "tab" : "chosen"}
                                  disabled={saving}
                                  onChange={(event) => changeTrayTitle({ follows_tab: event.target.value === "tab" })}
                                  className={SELECT_CLASS_NAME}
                                >
                                  <option value="chosen">{t("Chosen apps")}</option>
                                  <option value="tab">{t("Selected tab")}</option>
                                </select>
                              </div>
                              {trayTitle.follows_tab ? (
                                <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                                  <input
                                    type="checkbox"
                                    checked={!trayTitle.hides_tab_name}
                                    disabled={saving}
                                    onChange={(event) => changeTrayTitle({ hides_tab_name: !event.target.checked })}
                                    className="h-4 w-4 accent-orange-600"
                                  />
                                  {t("Show the app name (GPT, CLD, AGY)")}
                                </label>
                              ) : (
                                <div className="flex flex-wrap gap-x-5 gap-y-2">
                                  {displaySettings.tray_apps.map((app) => (
                                    <label key={app} className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                                      <input
                                        type="checkbox"
                                        checked={!trayTitle.hidden_apps.includes(app)}
                                        disabled={saving}
                                        onChange={() => changeTrayTitle({ hidden_apps: toggleTrayApp(trayTitle.hidden_apps, app) })}
                                        className="h-4 w-4 accent-orange-600"
                                      />
                                      {PROVIDER_LABELS[app]}
                                    </label>
                                  ))}
                                </div>
                              )}
                            </>
                          )}
                          <p className="text-xs text-gray-500 dark:text-gray-400">
                            {t("Automatic prioritizes the 5-hour limit. Usage Only shows both limits for a single app. If only a monthly limit is available, it appears instead. Signed-out apps are hidden.")}
                          </p>
                        </>
                      )}
                      {displaySettings.dock_display_mode !== null && (
                        <>
                          <label htmlFor="dock-display-mode" className={FIELD_LABEL}>{t("Dock Icon")}</label>
                          <select
                            id="dock-display-mode"
                            value={displaySettings.dock_display_mode}
                            disabled={saving}
                            onChange={(event) => void changeDisplaySetting("set_dock_display_mode", { mode: event.target.value })}
                            className={SELECT_CLASS_NAME}
                          >
                            <option value="show_in_dock">{t("Show in Dock")}</option>
                            <option value="menu_bar_only">{t("Menu Bar Only")}</option>
                          </select>
                          <p className="text-xs text-gray-500 dark:text-gray-400">{t("At least one of the Dock or tray icons stays visible so you can reopen AI Switcher.")}</p>
                        </>
                      )}
                    </>
                  ) : !error && <p className="text-sm text-gray-500 dark:text-gray-400">{t("Loading display settings...")}</p>}
                  {error === "read" && (
                    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-600 dark:text-red-300">
                      {t("Could not load display settings.")}
                      <button className="font-medium underline" onClick={() => void loadDisplaySettings()}>{t("Retry")}</button>
                    </div>
                  )}
                  {error === "display" && <p role="alert" className="text-sm text-red-600 dark:text-red-300">{t("Could not save display settings. Try again.")}</p>}
                </>
              )}
            </section>
            <section className="space-y-3 border-t border-gray-100 pt-4 dark:border-gray-800">
              <SectionHeading>{t("About")}</SectionHeading>
              <dl className="grid grid-cols-2 gap-x-5 gap-y-3 text-sm text-gray-700 dark:text-gray-200">
                <div>
                  <dt className={FIELD_LABEL}>AI Switcher</dt>
                  <dd className="mt-1 tabular-nums"><bdi>{appVersion}</bdi></dd>
                </div>
                <div>
                  <dt className={FIELD_LABEL}>Codex Switcher</dt>
                  <dd className="mt-1 tabular-nums"><bdi>{codexSwitcherBase.version}</bdi></dd>
                </div>
                <div className="col-span-full min-w-0">
                  <dt className={FIELD_LABEL}>{t("Base commit")}</dt>
                  <dd className="mt-1"><bdi><code className="text-xs">{codexSwitcherBase.commit}</code></bdi></dd>
                </div>
              </dl>
              <AppUpdates updates={updates} blocked={updateBlocked} />
            </section>
          </div>
          <div id="settings-panel-accounts" role="tabpanel" aria-labelledby="settings-tab-accounts" hidden={settingsTab !== "accounts"} className="space-y-5">
            <section className="space-y-3">
              <SectionHeading>{t("Codex Settings")}</SectionHeading>
              <CloseSettings
                appName="Codex"
                choices={codex}
                savePreference={savePreference}
                reopenHint={t("On supported Linux installations, ChatGPT reopens after a successful account switch.")}
              />
              {desktop && /Windows/i.test(navigator.userAgent) && (
                <>
                  <label className="flex items-center gap-2 text-sm font-medium text-gray-900 dark:text-gray-100">
                    <input type="checkbox" checked={keepMinimized} onChange={(event) => saveKeepMinimized(event.target.checked)} className="h-4 w-4 accent-orange-600" />
                    {t("Keep Codex minimized on restart")}
                  </label>
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    {t("If Codex was minimized before a force close, reopen it in the taskbar. Otherwise, restore its previous window size and position.")}
                  </p>
                  {minimizedError && <p role="alert" className="text-sm text-red-600 dark:text-red-300">{t("Could not save the minimized window preference.")}</p>}
                </>
              )}
              <label className="flex items-center gap-2 text-sm font-medium text-gray-900 dark:text-gray-100">
                <input
                  type="checkbox"
                  checked={autoResumeSessions}
                  onChange={(event) => onAutoResumeSessionsChange(event.target.checked)}
                  className="h-4 w-4 accent-orange-600"
                />
                {t("Auto-resume interrupted conversations after switching")}
              </label>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {t("After switching accounts, resume recent chats stopped by the quota and chats interrupted when ChatGPT restarts. Completed chats and chats waiting for input are left alone. AI Switcher checks that each continuation starts.")}
              </p>
              <label className="flex items-start gap-2 text-sm font-medium text-gray-900 dark:text-gray-100">
                <input type="checkbox" checked={autoSwitchEnabled} onChange={(event) => onAutoSwitchEnabledChange(event.target.checked)} disabled={!desktop} className={CHECKBOX} />
                {t("Auto-switch when the active account runs out of quota")}
              </label>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {t("While Switcher is running, check once a minute and use the next saved ChatGPT account with confirmed quota. When only supported desktop sessions are running, automatically close and reopen Codex (even if manual reopening is off) and resume interrupted conversations when enabled above. Use graceful closing unless force close is selected above; unsaved work may be lost. Codex extensions in VS Code and Antigravity are also interrupted after a switch. Pause five minutes after a switch or error.")}
              </p>
            </section>
            {canCloseApps && (
              <section className="space-y-3 border-t border-gray-100 pt-4 dark:border-gray-800">
                <SectionHeading>{t("Claude Settings")}</SectionHeading>
                <CloseSettings
                  appName="Claude"
                  choices={claude}
                  savePreference={savePreference}
                  reopenHint={t("Applies to Claude Desktop. When switching accounts, it reopens after the switch succeeds.")}
                  canFollowCodex
                />
                <label className="flex items-start gap-2 text-sm font-medium text-gray-900 dark:text-gray-100">
                  <input type="checkbox" checked={carryChats} onChange={(event) => saveCarryChats(event.target.checked)} className={CHECKBOX} />
                  {t("Keep Claude Code chats when switching Claude accounts")}
                </label>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  {t("Switching Claude Desktop copies the Code tab's chat list to the account you switch to. Chat titles, project paths and the conversations on this computer from all saved accounts, also of other organizations, are then available there. Turning this off stops further copies and leaves the existing ones.")}
                </p>
                {carryChatsError && <p role="alert" className="text-sm text-red-600 dark:text-red-300">{t("Could not save the Claude chat preference.")}</p>}
              </section>
            )}
          </div>
          {desktop && (
            <div id="settings-panel-antigravity" role="tabpanel" aria-labelledby="settings-tab-antigravity" hidden={settingsTab !== "antigravity"} className="space-y-4">
              <SectionHeading>{t("Antigravity Settings")}</SectionHeading>
              {antigravity.supportsProfiles && settingsTab === "antigravity" &&
                <AntigravityBackups disabled={profileBusy || !!antigravity.profiles?.recovery_pending} />}
              {antigravity.supportsProfiles && (
                <div className="space-y-1">
                  <label className={CHECKBOX_LABEL}>
                    <input type="checkbox" checked={antigravity.autoSwitch} onChange={(event) => antigravity.setAutoSwitch(event.target.checked)} className={CHECKBOX} />
                    {t("Auto-switch Antigravity when Gemini reaches its limit")}
                  </label>
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    {t("Read usage on each profile you want to use. AI Switcher restarts Antigravity only when it has a recent reading that confirms available Gemini quota on another profile.")}
                  </p>
                </div>
              )}
              <label className={CHECKBOX_LABEL}>
                <input type="checkbox" checked={manualWarmup} onChange={(event) => antigravity.setManualWarmup(event.target.checked)} className={CHECKBOX} />
                {t("Enable manual warm-up")}
              </label>
              <label className={CHECKBOX_LABEL}>
                <input type="checkbox" checked={!!auto?.enabled} disabled={!antigravity.canToggleAuto || profileBusy} onChange={antigravity.toggleAuto} className={CHECKBOX} />
                {t("Auto warm-up")}
              </label>
              <label className={CHECKBOX_LABEL}>
                <input type="checkbox" checked={antigravity.warmsPartner} disabled={!auto || !antigravity.quota?.email || antigravity.isAutoElsewhere || profileBusy}
                  onChange={(event) => void antigravity.changeAuto({ withPartner: event.target.checked, email: antigravity.quota?.email })} className={CHECKBOX} />
                {t("Also warm up the Claude and GPT models inside Antigravity")}
              </label>
              <section className="space-y-2 border-t border-gray-100 pt-4 dark:border-gray-800">
                <label className={CHECKBOX_LABEL}>
                  <input type="checkbox" checked={timer.enabled} disabled={profileBusy || (!timer.enabled && !antigravity.quota?.email)} onChange={(event) => timer.setEnabled(event.target.checked)} className={CHECKBOX} />
                  {t("Timed warm-up")}
                </label>
                {timer.times.map(time => (
                  <div key={time} className="flex items-center justify-between gap-3 text-sm">
                    <span>{formatScheduleTime(time)}</span>
                    <button type="button" className="text-red-600 dark:text-red-300" onClick={() => timer.setTimes(timer.times.filter(entry => entry !== time))}>
                      {t("Remove {0}", formatScheduleTime(time))}
                    </button>
                  </div>
                ))}
                <div className="flex items-center gap-2">
                  <input type="time" aria-label={t("Warm-up time")} value={warmupTime} onChange={(event) => setWarmupTime(event.target.value)} className={SELECT_CLASS_NAME} />
                  <button type="button" disabled={!warmupTime || timer.times.includes(warmupTime)} className="rounded-lg bg-gray-100 px-3 py-2 text-sm disabled:opacity-50 dark:bg-gray-800"
                    onClick={() => { timer.setTimes(normalizeTimedWarmupTimes([...timer.times, warmupTime])); setWarmupTime(""); }}>{t("Add")}</button>
                </div>
              </section>
              {canCloseApps && (
                <CloseSettings
                  appName="Antigravity"
                  choices={{ close: antigravityClose }}
                  savePreference={savePreference}
                  canFollowCodex
                />
              )}
            </div>
          )}
        </div>
        <div className="flex shrink-0 justify-end border-t border-gray-100 px-5 py-3 dark:border-gray-800 sm:px-6">
          <button onClick={onClose} disabled={saving} className="px-4 py-2 text-sm font-medium rounded-lg bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 disabled:opacity-50">{t("Done")}</button>
        </div>
      </div>
    </Modal>
  );
}
