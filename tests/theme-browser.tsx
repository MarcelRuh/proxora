import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionUserProvider } from "@/components/auth/session-user";
import { LoginForm } from "@/components/auth/login-form";
import { LocaleProvider } from "@/components/i18n/locale-provider";
import { AppShell } from "@/components/layout/app-shell";
import { UiThemeProvider } from "@/components/theme/ui-theme-provider";
import { AppearanceSection } from "@/components/settings/appearance-section";
import { ALL_PERMISSIONS } from "@/lib/permissions";
import { VncConsole } from "@/components/console/vnc-console";
import { ZfsSection } from "@/components/storage/zfs-section";
import Dashboard from "@/app/(app)/dashboard/page";
import { UI_THEME_BOOTSTRAP } from "@/lib/ui-theme";
import type { SessionUser } from "@/lib/types";

const user: SessionUser = {
  id: "demo", username: "alex", email: "alex@example.org",
  role: { id: "ops", slug: "admin", name: "Admin", permissions: [...ALL_PERMISSIONS] },
  allowedGuests: null, allowedHostIds: null, guestPermissions: null, hostPermissions: null,
};
// A stopped guest exercises the toolbar without ever opening a WebSocket.
function HostDetails() {
  const pool = { size: 1024, alloc: 512, free: 512 };
  return (
    <>
      <VncConsole hostId="nova" node="nova" vmid={101} running={false} />
      <ZfsSection hostId="nova" block={{ zfs: [{ node: "nova", pools: [
        { ...pool, name: "rpool", health: "ONLINE" }, { ...pool, name: "data", health: "DEGRADED" },
      ] }] }} />
    </>
  );
}
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const init = document.createElement("script");
init.textContent = UI_THEME_BOOTSTRAP;
document.head.appendChild(init);
createRoot(document.getElementById("root")!).render(
  <LocaleProvider>
    <UiThemeProvider>
      <QueryClientProvider client={client}>
        <SessionUserProvider user={user}>
          {location.pathname === "/login" ? <LoginForm next="/" /> : (
            <AppShell user={user}>
              {location.pathname === "/settings" ? <AppearanceSection /> :
                location.pathname === "/details" ? <HostDetails /> : <Dashboard />}
            </AppShell>
          )}
        </SessionUserProvider>
      </QueryClientProvider>
    </UiThemeProvider>
  </LocaleProvider>,
);
