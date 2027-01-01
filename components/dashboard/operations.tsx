"use client";

import { useQuery } from "@tanstack/react-query";
import type { Operations } from "@/app/api/system/operations/route";
import { useI18n } from "@/components/i18n/locale-provider";
import type { SelfUpdateStatus } from "@/components/settings/self-update-section";
import { api } from "@/lib/api";

export function OperationsSummary({ update }: { update?: SelfUpdateStatus | null }) {
  const { t, locale } = useI18n();
  const { data, isError } = useQuery({
    queryKey: ["operations"],
    queryFn: () => api<Operations>("/api/system/operations"),
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
  const catalog = isError ? null : data?.catalog;
  const backups = isError ? null : data?.backups;
  const fallback = isError || data ? "unknown" : "pending";
  const updateState = !update ? "unknown" : update.updating ? "updating" : update.progress?.step === "error"
    ? "failed" : update.updateAvailable ? "available" : update.remoteVersion ? "current" : "unknown";
  const rows = [
    { label: t("ops.backup"), check: backups?.backup },
    { label: t("ops.restore"), check: backups?.restore },
    { label: "Community Scripts", check: catalog, detail: catalog?.source
      ? `${t(`ops.${catalog.source}`)} · ${catalog.durationMs} ms` : null },
    ...(update !== undefined ? [{
      label: "Proxora", check: { state: updateState, lastSuccess: null },
      detail: update ? `v${update.currentVersion}` : null,
    } as const, {
      label: "GitHub", check: { state: update?.remoteVersion ? "ok" : "unknown", lastSuccess: null },
      detail: update?.remoteVersion ? `v${update.remoteVersion}` : null,
    } as const] : []),
  ];
  return (
    <section aria-label={t("ops.title")} className="operations-summary proxora-panel p-4">
      <h2 className="mb-3 text-sm font-medium">{t("ops.title")}</h2>
      <dl className={update === undefined ? "grid gap-3 sm:grid-cols-3" : "grid gap-3 sm:grid-cols-2 xl:grid-cols-5"}>
        {rows.map(({ label, check, detail }) => {
          const state = check?.state ?? fallback;
          const warn = ["overdue", "failed", "stale"].includes(state);
          return (
            <div key={label} data-state={state}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-sm">
                <span className={warn ? "font-semibold text-destructive" : "font-medium"}>{t(`ops.${state}`)}</span>
                {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
                {check?.lastSuccess ? (
                  <time className="block text-xs text-muted-foreground" dateTime={new Date(check.lastSuccess).toISOString()}>
                    {t("ops.last")} {new Date(check.lastSuccess).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" })}
                  </time>
                ) : null}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
