import { expect, it, vi } from "vitest";
import {
  type LockedOutputClientMember,
  outputClientMember,
} from "../../apps/api/src/output-client-authority";

type PoolClient = LockedOutputClientMember["transaction"];

const locked = () => {
  const query = vi.fn();
  const client = { query } as unknown as PoolClient;
  const proof: LockedOutputClientMember = {
    transaction: client,
    workspaceId: "workspace",
    actorId: "owner",
    member: {
      authority_revision: 7,
      capabilities: ["draft.read", "asset.use", "playout.rehearse"],
    },
  };
  return { client, query, proof };
};

it("retains all output permissions when reusing a member locked by this transaction", async () => {
  const { client, query, proof } = locked();
  await expect(
    outputClientMember(client, "workspace", "owner", proof),
  ).resolves.toBe(7);
  expect(query).not.toHaveBeenCalled();
});

it.each(["transaction", "workspaceId", "actorId"] as const)(
  "rejects locked authority from a different %s",
  async (field) => {
    const { client, proof } = locked();
    if (field === "transaction") proof.transaction = {} as PoolClient;
    else proof[field] = "other";
    await expect(
      outputClientMember(client, "workspace", "owner", proof),
    ).rejects.toThrow("output_client_authority_scope");
  },
);

it.each([
  { capabilities: null },
  { capabilities: ["draft.read", "playout.rehearse"] },
  { capabilities: ["asset.use"] },
])(
  "rejects absent or insufficient current membership: $capabilities",
  async ({ capabilities }) => {
    const { client, proof } = locked();
    proof.member = capabilities
      ? { authority_revision: 7, capabilities }
      : null;
    await expect(
      outputClientMember(client, "workspace", "owner", proof),
    ).rejects.toMatchObject({ status: 403, code: "forbidden" });
  },
);
