"use client";

import { useI18n } from "@/components/i18n/locale-provider";
import { Button } from "@/components/ui/button";

export type CreateLoadError = {
  message: "create.hostsFailed" | "create.optionsFailed" | "create.ipsFailed" | "create.mediaFailed";
  retry: () => void;
};

export function CreateOptionsError({ error }: { error: CreateLoadError | null }) {
  const { t } = useI18n();
  if (!error) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-danger md:col-span-2">
      <span>{t(error.message)}</span>
      <Button type="button" variant="outline" size="sm" onClick={() => error.retry()}>
        {t("common.retry")}
      </Button>
    </div>
  );
}
