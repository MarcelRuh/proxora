import type { ReactNode } from "react";

export function PageHeader({
  kicker,
  title,
  description,
  actions,
}: {
  kicker?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="page-heading flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {kicker ? <p className="proxora-section">{kicker}</p> : null}
        <h1 className="proxora-title mt-1 text-2xl md:text-3xl">{title}</h1>
        {description ? <p className="mt-2 max-w-2xl text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="page-actions flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
