import { apiRoute } from "@/server/http/api-route";
import { json } from "@/server/http/respond";
import { loadCreateIdentity } from "@/server/services/create-options";
import { getHostOrThrow } from "@/server/services/host-service";

export const GET = apiRoute(["vm.create", "lxc.create", "vm.clone", "lxc.clone"], async (_req, session, params) => {
  const host = await getHostOrThrow(params.id, session.user);
  const { nextid } = await loadCreateIdentity(host, [], false);
  return json({ nextid });
});
