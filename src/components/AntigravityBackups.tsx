import { useEffect, useState } from "react";
import { t } from "../i18n";
import { invokeBackend } from "../lib/platform";

interface Preview { days: number; count: number }

export function AntigravityBackups({ disabled }: { disabled: boolean }) {
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  async function load(days: number | null, apply = false) {
    setBusy(true);
    setSaved(false);
    setError("");
    try {
      setPreview(await invokeBackend<Preview>("antigravity_backups", { days, preview: !apply }));
      setSaved(apply);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void load(null); }, []);
  return <section className="space-y-2 border-t border-gray-100 pt-4 dark:border-gray-800">
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <label htmlFor="ag-backup-days">{t("Keep AI Switcher backups")}</label>
      <select id="ag-backup-days" disabled={disabled || busy} value={preview?.days ?? ""}
        onChange={event => void load(Number(event.target.value))}
        className="rounded-lg border border-gray-300 p-2 dark:border-gray-700 dark:bg-gray-800">
        {!preview && <option disabled value="">…</option>}
        {[7, 30, 90].map(days => <option key={days} value={days}>{days} {t("days")}</option>)}
        <option value="0">{t("Keep all")}</option>
      </select>
      <button type="button" disabled={disabled || busy || !preview}
        className="rounded-lg bg-blue-600 px-3 py-2 text-xs text-white disabled:opacity-50"
        onClick={() => preview && void load(preview.days, true)}>{t("Save")}</button>
    </div>
    <p className="text-xs text-gray-500 dark:text-gray-400">
      {t("The three newest copies and shared backups are always kept. Older copies are cleaned up on save and after switches.")}
    </p>
    {preview && <p className="text-xs" role="status">{saved ? t("Saved") : t("Backups to delete on save · {0}", preview.count)}</p>}
    {error && <p role="alert" className="text-xs text-red-500">{t(error)}</p>}
  </section>;
}
