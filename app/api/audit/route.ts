import { apiRoute } from "@/server/http/api-route";
import { json } from "@/server/http/respond";
import { prisma } from "@/lib/db";

export const GET = apiRoute("audit.view", async (req) => {
  const params = new URL(req.url).searchParams;
  const size = Number(params.get("take"));
  const take = Number.isSafeInteger(size) && size > 0 ? Math.min(size, 200) : 50;
  const cursor = params.get("cursor");
  const result = params.get("result");
  const text = params.get("q")?.trim().slice(0, 100);
  const match = { contains: text?.replace(/[\\_%]/g, "\\$&"), mode: "insensitive" as const };
  const logs = await prisma.auditLog.findMany({
    take: take + 1,
    where: {
      ...(result === "SUCCESS" || result === "FAILURE" ? { result } : {}),
      ...(text ? { OR: [
        { action: match }, { target: match }, { ip: match },
        { user: { username: match } }, { host: { name: match } },
      ] } : {}),
    },
    ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: {
      user: { select: { username: true } },
      host: { select: { name: true } },
    },
  });
  return json({ logs: logs.slice(0, take), nextCursor: logs.length > take ? logs[take - 1].id : null });
});
