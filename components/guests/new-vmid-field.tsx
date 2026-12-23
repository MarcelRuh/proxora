"use client";

import { useId } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import { Input, Label } from "@/components/ui/input";
import { isReservedVmid, isValidNewVmid, MAX_AUTO_VMID, MIN_VMID } from "@/lib/next-vmid";

export function NewVmidField({
  label,
  value,
  noSuggestion,
  onChange,
}: {
  label: string;
  value: string;
  noSuggestion?: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const vmid = Number(value);
  const showHint = noSuggestion && value === "";
  const invalid = value !== "" && !isValidNewVmid(vmid);
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        inputMode="numeric"
        value={value}
        aria-invalid={invalid}
        aria-describedby={invalid || showHint ? `${id}-message` : undefined}
        onChange={(e) => {
          if (/^\d*$/.test(e.target.value)) onChange(e.target.value);
        }}
      />
      {invalid ? (
        <p id={`${id}-message`} className="text-xs text-danger" role="alert">
          {isReservedVmid(vmid) ? t("create.vmidReserved") : t("create.vmidInvalid", { min: MIN_VMID })}
        </p>
      ) : showHint ? (
        <p id={`${id}-message`} className="text-xs text-muted-foreground" role="status">
          {t("create.vmidExhausted", { min: MIN_VMID, max: MAX_AUTO_VMID })}
        </p>
      ) : null}
    </div>
  );
}
