import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";

export function ProgressBar({
  value,
  label,
  className,
  autoTone = true,
  tone = "primary",
  indeterminate = false,
}: {
  value: number;
  label?: string;
  className?: string;
  autoTone?: boolean;
  tone?: "primary" | "warning" | "danger";
  indeterminate?: boolean;
}) {
  const clamped = Math.max(0, Math.min(100, value));
  const color = autoTone
    ? clamped >= 85
        ? "bg-danger"
        : clamped >= 60
          ? "bg-warning"
          : "proxora-fill"
    : tone === "danger"
      ? "bg-danger"
      : tone === "warning"
        ? "bg-warning"
        : "proxora-fill";
  return (
    <div
      className={cn("h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.06]", className)}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(clamped)}
    >
      {indeterminate ? (
        <div className={cn("proxora-meter-indeterminate h-full w-1/3 rounded-full", color)} />
      ) : (
        <div
          className={cn("proxora-meter h-full w-full origin-left rounded-full", color)}
          style={{ "--progress": clamped / 100 } as CSSProperties}
        />
      )}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-md bg-muted", className)} />;
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-[var(--ui-radius)] border border-dashed border-border px-6 py-16 text-center">
      <p className="text-sm font-medium">{title}</p>
      {description ? <p className="max-w-md text-sm text-muted-foreground">{description}</p> : null}
      {action}
    </div>
  );
}
