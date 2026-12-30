import { useState } from "react";
import { t } from "../i18n";
import type { useAntigravity } from "../hooks/useAntigravity";
import { antigravityUsage } from "../lib/antigravity";
import { formatClock } from "../lib/clockFormat";
import { AccountCard } from "./AccountCard";
import { AccountList, type AccountSort } from "./AccountList";
import { Modal } from "./Modal";

const BUTTON = "rounded-lg bg-gray-100 px-2.5 py-1.5 text-xs font-medium hover:bg-gray-200 disabled:opacity-50 dark:bg-gray-800 dark:hover:bg-gray-700";

function profileDate(value: string | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : `${date.toLocaleDateString()} · ${formatClock(date)}`;
}

export function AntigravityProfiles({
  antigravity,
  masked,
  listControls,
  deleteConfirmId,
  confirmAccountRemoval,
}: {
  antigravity: ReturnType<typeof useAntigravity>;
  masked: boolean;
  deleteConfirmId: string | null;
  confirmAccountRemoval: (id: string) => boolean;
  listControls: {
    searchQuery: string | null;
    onSearchChange: (value: string) => void;
    sort: AccountSort;
    onSortChange: (value: AccountSort) => void;
  };
}) {
  const { supportsProfiles, profiles, profileBusy, profileError, changeProfile, refreshProfiles } = antigravity;
  const [dialog, setDialog] = useState<{ kind: "switch" | "save"; name: string } | { kind: "add" } | { kind: "scan" } | null>(null);
  const [maskedCards, setMaskedCards] = useState<ReadonlySet<string>>(() => new Set());
  const { scanBusy, scanProgress, scanResult, scanStopping, scanErrors } = antigravity;
  const busy = profileBusy || antigravity.running !== null || antigravity.timer.running;
  if (!supportsProfiles) return null;

  const unsaved = !!profiles?.signed_in && profiles.active.length === 0;
  const blocked = busy || !profiles?.desktop_available || !!profiles.recovery_pending;
  const scanBlocked = busy || !antigravity.isInstalled || !profiles?.active.length || profiles.recovery_pending;
  const confirm = async () => {
    if (!dialog) return;
    if (dialog.kind === "scan") {
      if (scanBlocked) return;
      setDialog(null);
      await antigravity.checkAllProfiles();
      return;
    }
    if (blocked) return;
    if (await changeProfile(dialog)) setDialog(null);
  };
  const confirmLabel = dialog?.kind === "save" ? t("Save") : dialog?.kind === "add" ? t("Add account")
    : dialog?.kind === "scan" ? t("Check all profile limits") : t("Switch");
  const cards = profiles?.names.map(name => {
    const reading = antigravity.profileReadings.get(name);
    const metadata = profiles.metadata?.[name];
    return {
      id: `antigravity:${name}`,
      name,
      email: reading?.email ?? null,
      is_active: profiles.active.includes(name),
      plan_type: null,
      last_used_at: metadata?.last_used ?? null,
      created_at: metadata?.captured_at ?? "",
      usage: reading ? antigravityUsage(reading, t) : undefined,
      readAt: reading?.read_at ?? null,
    };
  }) ?? [];
  const active = cards.find(card => card.is_active);
  return (
    <section className="mb-2 space-y-2" aria-busy={profileBusy}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("Antigravity profiles")}</h2>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={BUTTON} disabled={busy} onClick={() => void refreshProfiles()}>{t("Refresh")}</button>
          {scanBusy ? (
            <button type="button" className={BUTTON} disabled={scanStopping} onClick={() => void antigravity.stopProfileCheck()}>{t("Stop checking")}</button>
          ) : (
            <button type="button" className={BUTTON} disabled={scanBlocked}
              onClick={() => setDialog({ kind: "scan" })}>{t("Check all profile limits")}</button>
          )}
          <button type="button" className={BUTTON} disabled={blocked || !profiles?.signed_in} onClick={() => setDialog({ kind: "save", name: "" })}>{t("Save current account")}</button>
          <button type="button" className="rounded-lg bg-gray-900 px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-gray-800 disabled:opacity-50 dark:bg-gray-100 dark:text-gray-900 dark:hover:bg-gray-200"
            disabled={blocked || unsaved} onClick={() => setDialog({ kind: "add" })}>{t("Add account")}</button>
        </div>
      </div>
      {scanBusy && <p role="status" className="text-sm text-gray-600 dark:text-gray-300">
        {scanStopping ? t("Stopping and restoring the original profile…") : scanProgress
          ? t("Checking profile {0} of {1}", scanProgress.current, scanProgress.total) : t("Working…")}
        {scanProgress && !masked && !maskedCards.has(scanProgress.profile) && !scanStopping && <span className="ml-2 break-all">{scanProgress.profile}</span>}
      </p>}
      {scanResult && <div role="status" className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-600 dark:text-gray-300">
        <p>{t("Profiles checked: {0}", scanResult.readings.length)}</p>
        {scanResult.errors.length > 0 && <p>{t("Profiles with errors: {0}", scanResult.errors.length)}</p>}
        {scanResult.cancelled && <p>{t("Profile check stopped")}</p>}
        {scanResult.problem && <p className="text-red-600 dark:text-red-300">{t(scanResult.problem)}</p>}
        {!scanResult.restored && <p className="text-red-600 dark:text-red-300">{t("Could not restore the original Antigravity profile")}</p>}
        {scanResult.desktop_reopen_failed && <p className="text-red-600 dark:text-red-300">{t("Profile restored, but the Antigravity desktop app could not be reopened")}</p>}
      </div>}
      {profiles?.recovery_pending && <div role="alert" className="space-y-2 text-sm text-amber-700 dark:text-amber-300">
        <p>{t("Recover the previous Antigravity transaction before changing profiles")}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={BUTTON} disabled={busy} onClick={() => void changeProfile({ kind: "recover" })}>{t("Retry recovery")}</button>
          {profiles.signed_in && !profiles.removal_pending && <button type="button" className={BUTTON} disabled={busy} onClick={() => {
            if (window.confirm(t("Keep the current login and discard the pending rollback?"))) void changeProfile({ kind: "keep_current" });
          }}>{t("Keep current login")}</button>}
        </div>
      </div>}
      {profiles && !profiles.desktop_available && <p className="text-sm text-gray-500">{t("Antigravity desktop is not available")}</p>}
      {unsaved && <p className="text-sm text-amber-700 dark:text-amber-300">{t("Save the current Antigravity account before switching")}</p>}
      {!profiles?.names.length && <p className="text-sm text-gray-500">{profiles ? t("No saved profiles") : t("Loading…")}</p>}
      {cards.length > 0 && <AccountList
        accounts={cards}
        activeAccount={active}
        loading={false}
        error={null}
        emptyHint="No saved profiles"
        onAdd={() => setDialog({ kind: "add" })}
        compact
        {...listControls}
        renderCard={card => {
          const canRead = card === active && !!antigravity.isInstalled;
          const savedAt = profileDate(card.created_at);
          const lastUsed = profileDate(card.last_used_at);
          const failedUsage = scanErrors.get(card.name) ??
            (Object.prototype.hasOwnProperty.call(profiles?.quota_failures ?? {}, card.name) ? t("Last check failed. Automatic switching to this profile is paused.") : null);
          const error = canRead && antigravity.error ? antigravity.error : failedUsage;
          const checking = scanBusy && scanProgress?.profile === card.name && !scanProgress.reading && !scanProgress.error;
          const autoActive = !!card.email && !!antigravity.auto?.enabled && antigravity.auto.email === card.email;
          return <AccountCard
            key={card.id}
            compact={card !== active}
            account={{ ...card, usageLoading: checking || (canRead && antigravity.running === "quota") }}
            appName="Antigravity"
            showPlan={false}
            usageReadAt={card.readAt}
            usagePlaceholder={t("Usage not read yet")}
            metadata={(savedAt || lastUsed) && <>
              {savedAt && <p>{t("Profile saved: {0}", savedAt)}</p>}
              {lastUsed && <p>{t("Last used: {0}", lastUsed)}</p>}
            </>}
            details={error && <p role="status" className="text-red-600 dark:text-red-300">{t(error)}</p>}
            onSwitch={() => setDialog({ kind: "switch", name: card.name })}
            onDelete={() => {
              if (!busy && !profiles?.recovery_pending && confirmAccountRemoval(card.id)) {
                void changeProfile({ kind: "remove", name: card.name });
              }
            }}
            deleteArmed={deleteConfirmId === card.id}
            deleteDisabled={busy || profiles?.recovery_pending}
            switchDisabled={blocked || unsaved}
            switching={profileBusy && dialog?.kind === "switch" && dialog.name === card.name}
            onRefresh={canRead ? antigravity.readQuota : undefined}
            refreshDisabled={busy || profiles?.recovery_pending}
            onWarmup={canRead && card.email && antigravity.manualWarmup ? antigravity.warmUp : undefined}
            warmingUp={canRead && antigravity.running === "warmup"}
            warmupDisabled={busy || profiles?.recovery_pending}
            autoWarmupEnabled={autoActive}
            autoWarmupSaving={busy || !antigravity.canToggleAuto}
            onToggleAutoWarmup={canRead ? antigravity.toggleAuto : undefined}
            masked={masked || maskedCards.has(card.name)}
            onToggleMask={masked ? undefined : () => setMaskedCards(previous => {
              const next = new Set(previous);
              if (!next.delete(card.name)) next.add(card.name);
              return next;
            })}
          />;
        }}
      />}
      {profileError && !dialog && <p role="alert" className="text-sm text-red-600 dark:text-red-300">{t(profileError)}</p>}
      {dialog && (
        <Modal labelledBy="antigravity-profile-action" onCancel={profileBusy ? undefined : () => setDialog(null)}>
          <form className="space-y-4 p-5" onSubmit={(event) => { event.preventDefault(); void confirm(); }}>
            <h2 id="antigravity-profile-action" className="text-lg font-semibold">
              {dialog.kind === "switch" ? t("Switch Antigravity profile") : confirmLabel}
            </h2>
            <p className="text-sm text-gray-600 dark:text-gray-300">
              {dialog.kind === "add"
                ? t("Antigravity will open for sign-in. After signing in, return here and save the current account.")
                : dialog.kind === "scan"
                  ? t("Save your work in Antigravity first. AI Switcher closes the desktop app for the console check and reopens it after restoring the original profile.")
                  : t("Antigravity will restart. Save any open work before continuing.")}
            </p>
            {dialog.kind === "save" && (
              <label className="block space-y-1 text-sm">
                <span>{t("Profile name")}</span>
                <input required autoFocus value={dialog.name} maxLength={64} pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,63}"
                  title={t("Use Latin letters, digits, dots, underscores or hyphens for the profile name")}
                  className="block w-full rounded-lg border border-gray-300 bg-transparent px-3 py-2 dark:border-gray-700"
                  onChange={event => setDialog({ kind: "save", name: event.target.value })} />
              </label>
            )}
            {dialog.kind === "switch" && <p className={`break-all text-sm font-medium ${masked || maskedCards.has(dialog.name) ? "select-none blur-sm" : ""}`}>{dialog.name}</p>}
            {profileError && <p role="alert" className="text-sm text-red-600 dark:text-red-300">{t(profileError)}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className={BUTTON} disabled={profileBusy} onClick={() => setDialog(null)}>{t("Cancel")}</button>
              <button type="submit" className={BUTTON} disabled={dialog.kind === "scan" ? scanBlocked : blocked}>
                {profileBusy ? t("Working…") : confirmLabel}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
