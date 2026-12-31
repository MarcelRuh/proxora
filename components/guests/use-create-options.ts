"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiRequestError } from "@/lib/api";
import { createOptionsPath, mergeCreateOptions, sameHostPlaceholder, type CreateOptions } from "@/lib/guest-create-options";
import type { CreateLoadError } from "@/components/guests/create-options-error";
import type { LxcIpMode } from "@/lib/lxc-net";

export type { CreateOptions };

export function useCreateOptions(hostId: string, ipMode: LxcIpMode, node = "", networkId?: string) {
  const nodeParam = node.trim();
  const options = useQuery({
    queryKey: ["options", hostId, nodeParam],
    enabled: Boolean(hostId),
    queryFn: () => api<CreateOptions>(createOptionsPath(hostId, { node: nodeParam || undefined })),
    staleTime: 0,
    placeholderData: (previous, previousQuery) => sameHostPlaceholder(hostId, previous, previousQuery),
  });
  const media = useQuery({
    // Both volume collectors scan the entire host, regardless of the selected node.
    queryKey: ["options-media", hostId],
    enabled: Boolean(hostId),
    queryFn: () => api<Pick<CreateOptions, "isos" | "templates">>(createOptionsPath(hostId, { media: "only" })),
    staleTime: 20_000,
  });
  const ips = useQuery({
    queryKey: ["options-ips", hostId],
    refetchInterval: (q) => q.state.data?.uncheckedNetworks?.length && q.state.dataUpdateCount < 3 ? 1500 : false,
    enabled: Boolean(hostId) && ipMode === "static",
    queryFn: () =>
      api<Pick<CreateOptions, "usedIps" | "usedVmids" | "nextid" | "uncheckedNetworks">>(createOptionsPath(hostId, { ips: true })),
    staleTime: 0,
  });

  // A previous visit may have just assigned the cached ID. Wait for this form's first check.
  const identity = ipMode === "static" ? ips : options;
  const selected = options.data?.networks?.find(n => n.id === networkId) ?? options.data?.networks?.[0];
  const incomplete = ipMode === "static" && Boolean(ips.data?.uncheckedNetworks?.includes(selected?.id ?? networkId ?? ""));
  const waitingForIdentity = incomplete || !identity.data || identity.isError || (identity.isFetching && !identity.isFetchedAfterMount);
  const data = useMemo(
    () =>
      mergeCreateOptions(
        options.data,
        media.data,
        waitingForIdentity ? { nextid: null } : ipMode === "static" ? ips.data : undefined,
        networkId,
      ),
    [options.data, media.data, ips.data, ipMode, networkId, waitingForIdentity],
  );

  const noSuggestion = !waitingForIdentity && data?.nextid === null;
  const ipError = incomplete || (ipMode === "static" && ips.isError);
  const error: CreateLoadError | null = options.isError || ipError || media.isError
    ? {
        message: options.isError ? "create.optionsFailed" : ipError ? "create.ipsFailed" : "create.mediaFailed",
        retry: () => {
          if (options.isError) void options.refetch();
          if (ipError) void ips.refetch();
          if (media.isError) void media.refetch();
        },
      }
    : null;
  function recheckConflict(cause: Error) {
    if (cause instanceof ApiRequestError && (cause.status === 409 || cause.code === "IP_CHECK_INCOMPLETE")) {
      void identity.refetch();
    }
  }
  return { data, noSuggestion, error, recheckConflict, identityUnavailable: options.isError || waitingForIdentity };
}
