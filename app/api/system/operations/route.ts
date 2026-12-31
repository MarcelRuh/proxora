import { apiRoute } from "@/server/http/api-route";
import { json } from "@/server/http/respond";
import { backupHealth } from "@/server/services/backup-health";
import { catalogHealth } from "@/server/services/community-scripts";

async function operations() {
  const [backups, catalog] = await Promise.all([backupHealth(), catalogHealth()]);
  return { backups, catalog };
}

export type Operations = Awaited<ReturnType<typeof operations>>;

export const GET = apiRoute(["updates.view", "proxora.update"], async () => json(await operations()));
