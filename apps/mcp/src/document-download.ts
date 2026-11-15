import { isAbsolute } from "node:path";
import {
  type DocumentIdentity,
  documentChunkSchema,
  documentIdentitySchema,
  documentManifestSchema,
} from "@webcg/contracts";
import type { WebCgApi } from "./api-client";
import { McpFailure } from "./errors";
import { writeVerifiedChunks } from "./verified-file";

export async function downloadDocument(
  api: Pick<WebCgApi, "get">,
  input: DocumentIdentity & { output: string; maxBytes?: number },
  signal?: AbortSignal,
) {
  const identity = documentIdentitySchema.parse({
    workspaceId: input.workspaceId,
    kind: input.kind,
    id: input.id,
    revision: input.revision,
  });
  if (!isAbsolute(input.output)) throw new McpFailure("invalid_request");
  const limit = input.maxBytes ?? 128 * 1024 * 1024;
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new McpFailure("invalid_request");
  const segments = [
    "document-transfers",
    identity.kind,
    identity.id,
    String(identity.revision),
  ];
  const matches = (value: DocumentIdentity) =>
    Object.entries(identity).every(
      ([key, item]) => value[key as keyof DocumentIdentity] === item,
    );
  const manifest = documentManifestSchema.parse(
    await api.get(identity.workspaceId, segments, {}, signal),
  );
  if (!matches(manifest)) throw new McpFailure("invalid_response");
  if (manifest.byteLength > limit) throw new McpFailure("response_too_large");
  const result = await writeVerifiedChunks(
    input.output,
    manifest,
    async (offset) => {
      const chunk = documentChunkSchema.parse(
        await api.get(
          identity.workspaceId,
          [...segments, "chunks"],
          { sha256: manifest.sha256, offset },
          signal,
        ),
      );
      if (!matches(chunk)) throw new McpFailure("invalid_response");
      return chunk;
    },
    signal,
  );
  return { status: "downloaded" as const, ...identity, ...result };
}
