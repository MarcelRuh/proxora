"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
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
    enabled: Boolean(hostId) && ipMode === "static",
    queryFn: () =>
      api<Pick<CreateOptions, "usedIps" | "usedVmids" | "nextid">>(createOptionsPath(hostId, { ips: true })),
    staleTime: 0,
  });

  // A previous visit may have just assigned the cached ID. Wait for this form's first check.
  const identity = ipMode === "static" ? ips : options;
  const waitingForIdentity = !identity.data || identity.isError || (identity.isFetching && !identity.isFetchedAfterMount);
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
  const ipError = ipMode === "static" && ips.isError;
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
  return { data, noSuggestion, error, identityUnavailable: options.isError || waitingForIdentity };
}
