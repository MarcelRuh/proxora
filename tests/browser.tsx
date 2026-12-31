import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@/components/i18n/locale-provider";
import { CommunityScriptsPanel } from "@/components/community-scripts/community-scripts-panel";
import { WebConsole } from "@/components/console/web-console";
import CreateLxcPage from "@/app/(app)/containers/create/page";
import { OperationsSummary } from "@/components/dashboard/operations";
import AuditPage from "@/app/(app)/audit/page";

const pages = {
  "/catalog": <CommunityScriptsPanel hosts={[]} hostId="" onHostChange={() => {}} />,
  "/console": <WebConsole hostId="sample" node="demo" kind="node" initialInput="echo test" />,
  "/create": <CreateLxcPage />,
  "/operations": <OperationsSummary />,
  "/audit": <AuditPage />,
};
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.querySelector("main")!).render(
  <LocaleProvider>
    <QueryClientProvider client={client}>{pages[location.pathname as keyof typeof pages]}</QueryClientProvider>
  </LocaleProvider>,
);
