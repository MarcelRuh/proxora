"use client";

import { useId } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import { Input, Label } from "@/components/ui/input";
import { isReservedVmid, isValidNewVmid, MIN_VMID } from "@/lib/next-vmid";

export function NewVmidField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const vmid = Number(value);
  const invalid = value !== "" && !isValidNewVmid(vmid);
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        inputMode="numeric"
        value={value}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={(e) => {
          if (/^\d*$/.test(e.target.value)) onChange(e.target.value);
        }}
      />
      {invalid ? (
        <p id={`${id}-error`} className="text-xs text-danger" role="alert">
          {isReservedVmid(vmid) ? t("create.vmidReserved") : t("create.vmidInvalid", { min: MIN_VMID })}
        </p>
      ) : null}
    </div>
  );
}
