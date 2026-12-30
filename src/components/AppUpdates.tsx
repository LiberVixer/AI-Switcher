import type { useAppUpdates } from "../hooks/useAppUpdates";
import { t } from "../i18n";

interface Props {
  updates: ReturnType<typeof useAppUpdates>;
  blocked: boolean;
  banner?: boolean;
}

const actionClass = "rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50";

export function AppUpdates({ updates, blocked, banner = false }: Props) {
  const { phase, result, error } = updates;
  if (!updates.supported || (banner && !updates.showBanner)) return null;

  const checking = phase === "checking";
  const installing = phase === "installing";
  const installed = phase === "installed";
  const busy = checking || installing;
  const status = () => {
    if (installing) return t("Installing update. Complete any system authorization prompt...");
    if (checking) return t("Checking for updates...");
    if (error) return result?.available ? t("Update available: v") + result.available + " · " + t(error) : t(error);
    if (installed) return t("Update ready. Restart to apply.");
    if (result?.available) return t("Update available: v") + result.available;
    if (result) return t("AI Switcher is up to date.");
  };

  return (
    <div className={banner
      ? "mb-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 dark:border-blue-900 dark:bg-blue-950"
      : "space-y-2 border-t border-gray-100 pt-3 dark:border-gray-800"}>
      {!banner && <label className="flex items-start gap-2 text-sm leading-5">
        <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-orange-600"
          checked={updates.daily} onChange={event => updates.changeDaily(event.target.checked)} />
        {t("Check GitHub daily and download updates automatically")}
      </label>}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span role="status" className={`min-w-0 flex-1 ${error ? "text-red-600 dark:text-red-300" : ""}`}>
          {status()}
        </span>
        {!banner && !installed && <button type="button" disabled={busy} onClick={updates.check}
          className="rounded-lg bg-gray-100 px-3 py-1.5 font-medium hover:bg-gray-200 disabled:opacity-50 dark:bg-gray-800 dark:hover:bg-gray-700">
          {t("Check for Updates")}
        </button>}
        {result?.available && !busy && <button type="button" className={actionClass} disabled={blocked}
          onClick={installed ? updates.restart : updates.install}>
          {installed ? t("Restart") : t("Update")}
        </button>}
        {banner && !busy && <button type="button" className="px-2 py-1 underline" onClick={updates.hide}>
          {t("Later")}
        </button>}
      </div>
    </div>
  );
}
