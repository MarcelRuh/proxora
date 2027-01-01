"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Archive,
  Activity,
  Box,
  Boxes,
  AppWindow,
  ClipboardList,
  ChevronDown,
  HardDrive,
  LayoutDashboard,
  LogOut,
  Menu,
  Search,
  Server,
  Settings,
  Shield,
  ArrowUpCircle,
  Library,
  Network,
  ScrollText,
  Users,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, useState, useSyncExternalStore, Suspense, type ComponentType, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { api } from "@/lib/api";
import { CommandSearch } from "@/components/layout/command-search";
import { useAptSummary } from "@/components/layout/apt-update-alert";
import { UiAtmosphere } from "@/components/layout/ui-atmosphere";
import { BrandMark } from "@/components/layout/brand-mark";
import type { SessionUser } from "@/lib/types";
import { INVENTORY_VIEW_PERMISSIONS, userHasAnyPermission, userHasPermission } from "@/lib/permissions";
import type { Permission } from "@/lib/permissions";
import { navItemVisible } from "@/lib/home-path";
import { APP_NAME, APP_VERSION } from "@/lib/version";
import { useQuery } from "@tanstack/react-query";
import type { SelfUpdateStatus } from "@/components/settings/self-update-section";
import { useI18n } from "@/components/i18n/locale-provider";
import { LocaleSwitch } from "@/components/i18n/locale-switch";
import { AndroidUpdateBanner } from "@/components/layout/android-update-banner";
import { UpdateBanner } from "@/components/layout/update-banner";
import { AndroidSessionTtl } from "@/components/layout/android-session-ttl";
import { PageSkeleton } from "@/components/layout/page-skeleton";
import type { MessageKey } from "@/lib/i18n/messages";
import type { SuiteEmbeds } from "@/lib/suite-embeds";

const NAV: Array<{
  href: string;
  labelKey: MessageKey;
  group: "operate" | "data" | "system";
  icon: ComponentType<{ className?: string }>;
  anyOf: Permission[];
}> = [
  { href: "/dashboard", labelKey: "nav.dashboard", group: "operate", icon: LayoutDashboard, anyOf: ["hosts.view"] },
  { href: "/hosts", labelKey: "nav.hosts", group: "operate", icon: Server, anyOf: ["hosts.view"] },
  { href: "/vms", labelKey: "nav.vms", group: "operate", icon: Boxes, anyOf: ["vm.view"] },
  { href: "/containers", labelKey: "nav.containers", group: "operate", icon: Box, anyOf: ["lxc.view"] },
  { href: "/templates", labelKey: "nav.templates", group: "operate", icon: Library, anyOf: ["lxc.create", "vm.create"] },
  {
    href: "/community-scripts",
    labelKey: "nav.communityScripts",
    group: "operate",
    icon: ScrollText,
    anyOf: ["hosts.view", "hosts.console"],
  },
  { href: "/tasks", labelKey: "nav.tasks", group: "operate", icon: Activity, anyOf: ["tasks.view"] },
  { href: "/storage", labelKey: "nav.storage", group: "data", icon: HardDrive, anyOf: ["storage.view", "zfs.view"] },
  { href: "/backups", labelKey: "nav.backups", group: "data", icon: Archive, anyOf: ["backup.view"] },
  { href: "/updates", labelKey: "nav.updates", group: "system", icon: Shield, anyOf: ["updates.view"] },
  { href: "/proxora", labelKey: "nav.proxora", group: "system", icon: ArrowUpCircle, anyOf: ["proxora.update", "updates.view"] },
  { href: "/users", labelKey: "nav.users", group: "system", icon: Users, anyOf: ["users.view"] },
  { href: "/roles", labelKey: "nav.roles", group: "system", icon: Shield, anyOf: ["roles.view"] },
  { href: "/audit", labelKey: "nav.audit", group: "system", icon: ClipboardList, anyOf: ["audit.view"] },
  { href: "/wireguard", labelKey: "nav.wireguard", group: "system", icon: Network, anyOf: ["peers.manage"] },
  { href: "/settings", labelKey: "nav.settings", group: "system", icon: Settings, anyOf: ["settings.view", "notifications.view"] },
];

const NAV_GROUPS: Array<{ id: "operate" | "ora" | "data" | "system"; labelKey: MessageKey }> = [
  { id: "operate", labelKey: "nav.groupOperate" },
  { id: "ora", labelKey: "nav.groupOra" },
  { id: "data", labelKey: "nav.groupData" },
  { id: "system", labelKey: "nav.groupSystem" },
];

export function AppShell({ children, user }: { children: ReactNode; user: SessionUser }) {
  const { t } = useI18n();
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  function closeMenu() {
    setOpen(false);
    // The trigger is inert until React has closed the drawer.
    requestAnimationFrame(() => menuButton.current?.focus());
  }

  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    const desktop = window.matchMedia("(min-width: 64rem)");
    function resetMenu() {
      if (desktop.matches) setOpen(false);
    }
    desktop.addEventListener("change", resetMenu);
    return () => desktop.removeEventListener("change", resetMenu);
  }, [open]);
  const [navPath, setNavPath] = useState(pathname);
  const [searchOpen, setSearchOpen] = useState(false);
  if (pathname !== navPath) {
    setNavPath(pathname);
    setOpen(false);
  }
  const { data: embeds } = useQuery({
    queryKey: ["embeds"],
    queryFn: () => api<SuiteEmbeds>("/api/embeds"),
    staleTime: 60_000,
  });
  const stackApps = embeds?.apps ?? [];
  const framePage = pathname.startsWith("/stack/");
  const shortcut = useSyncExternalStore(
    () => () => {},
    () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl+K"),
    () => "Ctrl+K",
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function logout() {
    await api("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  return (
    <div className="app-shell relative flex h-dvh overflow-hidden bg-background">
      <UiAtmosphere />
      <aside
        id="app-navigation"
        onKeyDown={(event) => {
          if (open && event.key === "Escape") closeMenu();
        }}
        className={cn(
          "app-sidebar max-lg:fixed inset-y-0 left-0 z-40 flex max-lg:h-dvh shrink-0 flex-col overflow-hidden border-r bg-sidebar text-sidebar-foreground backdrop-blur-md lg:inset-auto lg:self-stretch lg:translate-x-0",
          open ? "translate-x-0" : "invisible -translate-x-full lg:visible lg:translate-x-0",
        )}
      >
        <div className="app-brand flex shrink-0 items-center gap-3 px-4 py-4">
          <BrandMark className="h-11 w-11" />
          <div>
            <p className="proxora-logo text-lg leading-none">{APP_NAME.toUpperCase()}</p>
            <p className="mt-1 text-[9px] font-semibold uppercase tracking-[0.22em] text-sidebar-muted">
              {t("nav.subtitle")}
            </p>
          </div>
          <button
            type="button"
            ref={closeButton}
            aria-label={t("common.close")}
            className="ml-auto grid size-11 shrink-0 place-items-center lg:hidden"
            onClick={closeMenu}
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>
        <nav aria-label={t("nav.main")} className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {NAV_GROUPS.map((group) => {
            const items = NAV.filter((item) => item.group === group.id && navItemVisible(user, item.href, item.anyOf));
            const canSuite =
              userHasAnyPermission(user, INVENTORY_VIEW_PERMISSIONS) || userHasPermission(user, "settings.view");
            const suite = group.id === "ora" && canSuite && stackApps.length > 0;
            if (!items.length && !suite) return null;
            return (
              <NavGroup key={group.id} label={t(group.labelKey)}>
                {items.map((item) => (
                  <NavLink
                    key={item.href}
                    href={item.href}
                    label={t(item.labelKey)}
                    icon={item.icon}
                    active={
                      item.href === "/dashboard"
                        ? pathname === item.href
                        : pathname === item.href || pathname.startsWith(`${item.href}/`)
                    }
                    badge={
                      item.href === "/updates" && userHasPermission(user, "updates.view") ? <UpdatesBadge /> : undefined
                    }
                  />
                ))}
                {suite
                  ? stackApps.map((app) => (
                      <NavLink
                        key={app.id}
                        href={`/stack/${app.id}`}
                        label={app.name}
                        icon={AppWindow}
                        active={pathname === `/stack/${app.id}`}
                      />
                    ))
                  : null}
              </NavGroup>
            );
          })}
        </nav>
        <div className="app-sidebar-footer shrink-0 space-y-2 border-t p-3">
          <button
            onClick={() => setSearchOpen(true)}
            aria-label={t("nav.search")}
            title={`${t("nav.search")} (${shortcut})`}
            className="app-search flex h-9 w-full items-center gap-2 rounded-[var(--ui-radius)] border border-primary/40 px-3 text-xs font-semibold uppercase tracking-wider text-sidebar-muted hover:border-primary hover:text-foreground"
          >
            <Search className="h-3.5 w-3.5" />
            <span>{t("nav.search")}</span>
            <kbd className="ml-auto hidden text-[10px] text-sidebar-muted sm:inline">{shortcut}</kbd>
          </button>
          {userHasAnyPermission(user, ["proxora.update", "updates.view"]) ? <SidebarVersion /> : null}
          <div className="app-account flex items-center gap-2 px-1">
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium text-sidebar-foreground" title={user.username}>
                {user.username}
              </p>
              <p className="truncate text-[10px] text-sidebar-muted" title={user.role.name}>
                {user.role.name}
              </p>
            </div>
            <LocaleSwitch compact className="shrink-0" />
            <button
              type="button"
              onClick={() => void logout()}
              title={t("nav.logout")}
              aria-label={t("nav.logout")}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--ui-radius)] text-sidebar-muted hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>
      {open ? (
        <button
          type="button"
          aria-label={t("common.close")}
          className="fixed inset-0 z-30 bg-black/60 lg:hidden"
          tabIndex={-1}
          onClick={closeMenu}
        />
      ) : null}
      <div inert={open} className="app-main relative z-10 flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        <header className="sticky top-0 z-20 flex items-center gap-3 bg-background/80 px-4 py-3 backdrop-blur-md lg:hidden">
          <Button
            variant="outline"
            size="icon"
            ref={menuButton}
            aria-controls="app-navigation"
            onClick={() => setOpen(true)}
            aria-label={t("nav.menu")}
            aria-expanded={open}
          >
            <Menu className="h-4 w-4" />
          </Button>
          <BrandMark className="h-8 w-8" />
          <span className="proxora-logo min-w-0 flex-1 truncate text-sm">{APP_NAME.toUpperCase()}</span>
          <MobileUpdateLink user={user} />
        </header>
        <UpdateBanner />
        <main className={cn("flex min-h-0 flex-1 flex-col", framePage ? "overflow-hidden p-0" : "p-3 md:p-6")}>
          <AndroidUpdateBanner />
          <AndroidSessionTtl />
          <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
        </main>
      </div>
      <CommandSearch open={searchOpen} onOpenChange={setSearchOpen} />
    </div>
  );
}

// One permission-filtered set of links serves both the sidebar and the Atlas toolbar.
function NavGroup({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const group = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!expanded) return;
    function dismiss(event: Event) {
      if (!group.current?.contains(event.target as Node)) setExpanded(false);
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [expanded]);

  return (
    <div
      className="nav-group mb-2"
      ref={group}
      onKeyDown={(event) => {
        if (expanded && event.key === "Escape") {
          setExpanded(false);
          trigger.current?.focus();
        }
      }}
    >
      <p className="nav-heading px-3 pb-1 pt-2 text-[11px] text-sidebar-muted">{label}</p>
      <button
        type="button"
        ref={trigger}
        className="nav-trigger"
        aria-controls={id}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {label} <ChevronDown className="size-4" aria-hidden />
      </button>
      <div id={id} className="nav-links" onClick={() => setExpanded(false)}>{children}</div>
    </div>
  );
}

function NavLink({
  href,
  label,
  icon: Icon,
  active,
  badge,
}: {
  href: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  active: boolean;
  badge?: ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "app-nav-link flex min-h-11 items-center gap-2.5 px-3 py-2.5 text-sm lg:py-2 font-medium transition-colors lg:min-h-0",
        active ? "proxora-nav-active" : "text-sidebar-muted hover:bg-primary/10 hover:text-foreground",
      )}
    >
      <Icon className="h-4 w-4" />
      <span className="flex-1">{label}</span>
      {badge}
    </Link>
  );
}

function UpdatesBadge() {
  const { data } = useAptSummary();
  if (!data?.total) return null;
  return (
    <span className="rounded-full border border-warning/50 bg-warning/10 px-1.5 py-0.5 text-[10px] font-semibold text-warning">
      {data.total}
    </span>
  );
}

function MobileUpdateLink({ user }: { user: SessionUser }) {
  const { t } = useI18n();
  const allowed = userHasAnyPermission(user, ["proxora.update", "updates.view"]);
  const { data: status } = useQuery({
    queryKey: ["self-update"],
    queryFn: () => api<SelfUpdateStatus>("/api/system/self-update"),
    enabled: allowed,
    refetchInterval: (q) => (q.state.data?.updating ? 1500 : 60_000),
  });
  if (!allowed || !(status?.updateAvailable || status?.updating)) return null;
  return (
    <Link href="/proxora" className="shrink-0 text-xs font-semibold text-warning">
      {t("sidebar.update")}
    </Link>
  );
}

function SidebarVersion() {
  const { t } = useI18n();
  const { data: status } = useQuery({
    queryKey: ["self-update"],
    queryFn: () => api<SelfUpdateStatus>("/api/system/self-update"),
    refetchInterval: (q) => (q.state.data?.updating ? 1500 : 60_000),
  });
  const current = status?.currentVersion ?? APP_VERSION;
  const target = status?.targetVersion ?? current;
  const updating = Boolean(status?.updating);
  return (
    <Link href="/proxora" className="app-version block rounded-[var(--ui-radius)] border border-[var(--ui-chrome-border)] px-2 py-2 hover:border-primary/50">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="font-mono text-sidebar-foreground">
          {status?.updateAvailable || updating ? `${current} → ${target}` : `v${current}`}
        </span>
        {status?.updateAvailable || updating ? <span className="text-warning">{t("sidebar.update")}</span> : null}
      </div>
    </Link>
  );
}
