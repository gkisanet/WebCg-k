import { createPlayoutSchema } from "@webcg/contracts";

export type CreationRequest = {
  path: "/playout-projects";
  action: "playout.create";
  key: string;
  body: ReturnType<typeof createPlayoutSchema.parse>;
  uncertain?: boolean;
};
const storageKey = (owner: string, workspace: string) =>
  `webcg-playout-create-v1:${JSON.stringify([owner, workspace])}`;

/** Local recovery is never authority. Only the current API can confirm a result. */
export function readCreation(
  owner: string,
  workspace: string,
): CreationRequest | null {
  const raw = localStorage.getItem(storageKey(owner, workspace));
  if (raw === null) return null;
  const value = JSON.parse(raw);
  if (
    value.version !== 1 ||
    value.owner !== owner ||
    value.workspace !== workspace ||
    typeof value.key !== "string" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value.key)
  )
    throw new Error("invalid_creation_recovery");
  return {
    path: "/playout-projects",
    action: "playout.create",
    key: value.key,
    body: createPlayoutSchema.parse(value.body),
    uncertain: true,
  };
}

export function saveCreation(
  owner: string,
  workspace: string,
  request: CreationRequest,
) {
  localStorage.setItem(
    storageKey(owner, workspace),
    JSON.stringify({
      version: 1,
      owner,
      workspace,
      key: request.key,
      body: createPlayoutSchema.parse(request.body),
    }),
  );
}

export function clearCreation(owner: string, workspace: string, key: string) {
  // An older tab must not erase a newer request's recovery receipt.
  if (readCreation(owner, workspace)?.key === key)
    localStorage.removeItem(storageKey(owner, workspace));
}
