import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/hosts/[id]/options/route";

const mock = vi.hoisted(() => ({
  permission: vi.fn(),
  networks: vi.fn(async () => []),
  host: vi.fn(async () => ({ id: "h1" })),
  withClient: vi.fn(async (_id: string, _user: unknown, fn: (client: object) => unknown) => fn({})),
  media: vi.fn(async () => ({ isos: [{ volid: "local:iso/os.iso" }], templates: [] })),
  shell: vi.fn(async () => ({ nodes: [{ node: "a" }], storage: [], bridges: [] })),
  identity: vi.fn(async () => ({ nextid: 253, usedVmids: [] })),
}));

vi.mock("@/server/auth/session", () => ({ requireSession: async () => ({ user: { id: "u" } }) }));
vi.mock("@/lib/permissions", () => ({ userHasAnyPermission: mock.permission }));
vi.mock("@/server/http/respond", () => ({
  assertSameOrigin: () => undefined,
  json: (body: unknown) => Response.json(body),
  handleRouteError: (error: { status?: number }) => new Response(null, { status: error.status ?? 500 }),
}));
vi.mock("@/server/services/guest-ip-settings", () => ({ networksForHostId: mock.networks }));
vi.mock("@/server/services/host-service", () => ({ getHostOrThrow: mock.host, withHostClient: mock.withClient }));
vi.mock("@/server/services/create-options", () => ({
  loadCreateIdentity: mock.identity,
  loadCreateShell: mock.shell,
  loadCreateMedia: mock.media,
}));

function request(media: string) {
  return GET(new NextRequest("https://example.test/api/hosts/h1/options?media=" + media), {
    params: Promise.resolve({ id: "h1" }),
  });
}

describe("create media requests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.permission.mockReturnValue(true);
  });

  it("fetches the catalog once without reading bridges or scanning other hosts", async () => {
    expect(await (await request("only")).json()).toEqual({ isos: [{ volid: "local:iso/os.iso" }], templates: [] });
    expect(mock.withClient).toHaveBeenCalledWith("h1", { id: "u" }, expect.any(Function));
    expect(mock.media).toHaveBeenCalledTimes(1);
    expect(mock.identity).not.toHaveBeenCalled();
    expect(mock.shell).not.toHaveBeenCalled();
    expect(mock.networks).not.toHaveBeenCalled();
  });

  it("preserves the full response for existing clients", async () => {
    expect(await (await request("1")).json()).toMatchObject({ nextid: 253, isos: [{ volid: "local:iso/os.iso" }] });
    expect(mock.identity).toHaveBeenCalledTimes(1);
  });

  it("still requires host-scoped permissions before loading media", async () => {
    mock.permission.mockReturnValue(false);
    expect((await request("only")).status).toBe(403);
    expect(mock.withClient).not.toHaveBeenCalled();
  });
});
