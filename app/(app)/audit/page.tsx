"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { api } from "@/lib/api";
import { PageHeader } from "@/components/layout/page-header";
import { QueryGate } from "@/components/layout/query-gate";
import { EmptyState } from "@/components/ui/misc";
import { useI18n } from "@/components/i18n/locale-provider";

type Log = {
  id: string;
  action: string;
  target: string | null;
  ip: string | null;
  result: "SUCCESS" | "FAILURE";
  createdAt: string;
  user: { username: string } | null;
  host: { name: string } | null;
};

export default function AuditPage() {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState("");
  const { data, isLoading, error, refetch, hasNextPage, fetchNextPage, isFetching } = useInfiniteQuery({
    queryKey: ["audit", query, result],
    initialPageParam: "",
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ q: query, result, cursor: pageParam });
      return api<{ logs: Log[]; nextCursor: string | null }>(`/api/audit?${params}`);
    },
    getNextPageParam: page => page.nextCursor,
    refetchInterval: q => q.state.data && q.state.data.pages.length > 1 ? false : 30_000,
    staleTime: 15_000,
  });
  const logs = data?.pages.flatMap(page => page.logs) ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        kicker={t("page.security")}
        title={t("audit.title")}
        description={t("audit.description")}
      />
      <form className="flex flex-wrap gap-2" role="search" onSubmit={event => {
        event.preventDefault();
        setQuery(String(new FormData(event.currentTarget).get("q") ?? "").trim());
      }} onReset={() => { setQuery(""); setResult(""); }}>
        <Input type="search" name="q" maxLength={100} className="min-w-52 flex-1"
          aria-label={t("audit.search")} placeholder={t("audit.search")} />
        <select value={result} aria-label={t("audit.result")} onChange={event => setResult(event.target.value)}
          className="rounded-[var(--ui-radius)] border border-input bg-background px-2 text-sm">
          <option value="">{t("audit.all")}</option>
          <option value="SUCCESS">{t("audit.result.SUCCESS")}</option>
          <option value="FAILURE">{t("audit.result.FAILURE")}</option>
        </select>
        <Button type="submit">{t("audit.apply")}</Button>
        <Button variant="outline" type="reset">{t("audit.reset")}</Button>
      </form>
      <QueryGate isLoading={isLoading && !data} error={error} hasData={Boolean(data)} onRetry={() => void refetch()}>
        {logs.length === 0 ? (
          <EmptyState title={t(query || result ? "audit.none" : "audit.empty")} />
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>{t("audit.events")}</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="py-2">{t("audit.time")}</th>
                    <th>{t("audit.user")}</th>
                    <th>{t("audit.host")}</th>
                    <th>{t("audit.action")}</th>
                    <th>{t("audit.target")}</th>
                    <th>{t("audit.result")}</th>
                    <th>{t("audit.ip")}</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((l) => (
                    <tr key={l.id} className="border-t border-border">
                      <td className="py-2">
                        {new Date(l.createdAt).toLocaleString(locale === "en" ? "en-GB" : "de-DE")}
                      </td>
                      <td>{l.user?.username ?? "—"}</td>
                      <td>{l.host?.name ?? "—"}</td>
                      <td>{l.action}</td>
                      <td>{l.target}</td>
                      <td>
                        <Badge variant={l.result === "SUCCESS" ? "success" : "danger"}>
                          {t(`audit.result.${l.result}`)}
                        </Badge>
                      </td>
                      <td>{l.ip}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {hasNextPage && (
                <Button className="mt-4" variant="outline" disabled={isFetching} onClick={() => void fetchNextPage()}>
                  {t("audit.more")}
                </Button>
              )}
            </CardContent>
          </Card>
        )}
      </QueryGate>
    </div>
  );
}
