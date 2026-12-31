import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { GET } from "@/app/api/audit/route";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ prisma: { auditLog: { findMany } } }));
vi.mock("@/server/http/api-route", () => ({
  apiRoute: (permission: string, handler: unknown) => {
    if (permission !== "audit.view") throw new Error("Missing audit permission");
    return handler;
  },
}));
vi.mock("@/server/http/respond", () => ({ json: (body: unknown) => Response.json(body) }));

async function load(params: string) {
  const req = new NextRequest("https://example.test/api/audit?" + params);
  const response = await GET(req, { params: Promise.resolve({}) });
  return response.json();
}

it("filters by result and literal search, and only returns a cursor if another row exists", async () => {
  findMany.mockResolvedValueOnce([{ id: "c" }, { id: "b" }, { id: "a" }]);
  expect(await load("take=2&q=vm_1&result=FAILURE")).toEqual({ logs: [{ id: "c" }, { id: "b" }], nextCursor: "b" });
  expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({
    take: 3, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    where: { result: "FAILURE", OR: expect.arrayContaining([{ target: { contains: "vm\\_1", mode: "insensitive" } }]) },
  }));
  findMany.mockResolvedValueOnce([{ id: "a" }]);
  expect(await load("take=2&cursor=b")).toEqual({ logs: [{ id: "a" }], nextCursor: null });
  expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: { id: "b" }, skip: 1 }));
});

it.each(["-2", "0", "NaN", "1.5"])("uses a safe page size for %s", async value => {
  findMany.mockResolvedValueOnce([]);
  await load("take=" + value);
  expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 51 }));
});
