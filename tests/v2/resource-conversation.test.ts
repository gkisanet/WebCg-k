import type { CommunicationTarget } from "@webcg/contracts";
import { expect, it } from "vitest";
import {
  loadCatalogCommunication,
  resourceCommunicationTarget,
} from "../../apps/studio/src/connected/communication/resource-conversation";
import type {
  GraphicApi,
  ResourceAccess,
} from "../../apps/studio/src/services/api";

it("uses existing graphics/grid/HTML resource namespaces and rejects a missing or mismatched source", () => {
  for (const [page, kind, source] of [
    ["graphics", "graphic", "publication"],
    ["grids", "grid", "catalog"],
    ["html", "html", "catalog"],
  ]) {
    const params = new URLSearchParams({
      resourcePage: page ?? "",
      resource: "asset-a",
      source: source ?? "",
      revision: "2",
    });
    expect(resourceCommunicationTarget(params)).toEqual({
      kind,
      id: "asset-a",
      source,
      revision: 2,
    });
    params.set("revision", "1.2");
    expect(resourceCommunicationTarget(params)).toBeNull();
    params.set("revision", "2");
    params.set("source", "wrong");
    expect(resourceCommunicationTarget(params)).toBeNull();
  }
});
it("loads the current authorized catalog while retaining the thread's origin and does not mark unseen content read", async () => {
  const calls: string[] = [],
    target: CommunicationTarget = {
      kind: "grid",
      id: "grid-a",
      source: "catalog",
      revision: 1,
    };
  const context = {
    target: { ...target, revision: 2 },
    title: "가이드",
    href: "/grids/?workspace=workspace-a&item=grid-a",
    scope: "private",
    canManage: true,
  };
  const record = {
    id: "grid-a",
    workspaceId: "workspace-a",
    revision: 2,
    value: {
      kind: "grid",
      title: "가이드",
      description: "설명",
      width: 1920,
      height: 1080,
      columns: 12,
      rows: 8,
      safePercent: 5,
    },
    access: { scope: "private", ownerActorId: "actor-a" },
    updatedAt: "2026-10-05T00:00:00Z",
  };
  const api: Pick<
    GraphicApi,
    "request" | "allowed" | "workspace" | "owner" | "validAccess"
  > = {
    workspace: "workspace-a",
    owner: "actor-a",
    allowed: () => true,
    validAccess: (
      access: ResourceAccess | undefined,
    ): access is ResourceAccess => !!access,
    request: async <T>(path: string) => {
      calls.push(path);
      return (
        path.startsWith("/communication/context")
          ? context
          : path.startsWith("/catalog/")
            ? record
            : { items: [], nextCursor: null }
      ) as T;
    },
  };
  const value = await loadCatalogCommunication(
    api,
    target,
    new AbortController().signal,
  );
  expect(value.context.target.revision).toBe(2);
  expect(value.title).toBe("가이드");
  expect(value.threads).toEqual([]);
  expect(
    calls.every((p) => !p.endsWith("/read") && !p.includes("/commands")),
  ).toBe(true);
  record.workspaceId = "other";
  await expect(
    loadCatalogCommunication(api, target, new AbortController().signal),
  ).rejects.toThrow("invalid_response");
  record.workspaceId = "workspace-a";
  record.access.ownerActorId = "other";
  await expect(
    loadCatalogCommunication(api, target, new AbortController().signal),
  ).rejects.toThrow("invalid_response");
});
