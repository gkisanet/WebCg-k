import { readFileSync } from "node:fs";
import {
  buildPlayoutOutputCandidate,
  HTML_OUTPUT_RUNTIME_VERSION,
  outputSyncManifestPayload,
  outputSyncManifestSchema,
  RUNTIME_VERSION,
} from "@webcg/contracts";
import { digest } from "../../../apps/output-client/src/manifest";
import { htmlTransitionFixture } from "./html-transitions";

export function syncBundle(revision = 1, imageName = "alternate-hd.png") {
  const fixture = htmlTransitionFixture();
  const bytes = readFileSync(new URL(`./assets/${imageName}`, import.meta.url));
  const sha256 = digest(bytes);
  const id = `image-${sha256.slice(0, 16)}`;
  const descriptor = {
    id,
    revision: 1,
    url: `/api/v2/workspaces/${fixture.project.workspaceId}/assets/${id}/revisions/1/content`,
  };
  fixture.publication.document.fields.push({
    id: "photo",
    key: "photo",
    label: "사진",
    type: "image",
  });
  fixture.publication.document.values.photo = {
    kind: "image-asset",
    asset: descriptor,
    sha256,
    byteLength: bytes.length,
    width: 1920,
    height: 1080,
  };
  fixture.project.revision = revision;
  const candidate = buildPlayoutOutputCandidate(
    fixture.project,
    { ...fixture.request, expectedRevision: revision },
    fixture.materials,
  );
  const manifest = outputSyncManifestSchema.parse({
    schemaVersion: 1,
    bundleId: "0".repeat(64),
    scope: {
      workspaceId: fixture.project.workspaceId,
      clientId: "client",
      bindingRevision: 2,
      projectId: fixture.project.id,
      sessionId: "session",
      profile: "hd",
    },
    project: { id: fixture.project.id, revision },
    runtimeVersion: RUNTIME_VERSION,
    htmlRuntimeVersion: HTML_OUTPUT_RUNTIME_VERSION,
    dependencyStatus: "runtime-check-required",
    sequences: [
      {
        id: candidate.sequence.id,
        revision: candidate.sequence.revision,
        layers: candidate.layers,
      },
    ],
    assets: [
      {
        kind: "image",
        id,
        revision: 1,
        descriptor,
        sha256,
        byteLength: bytes.length,
      },
    ],
  });
  manifest.bundleId = digest(outputSyncManifestPayload(manifest));
  return { manifest, bytes, sha256 };
}
export const imageResponse = (bytes: Buffer) =>
  new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "image/png",
      "content-length": String(bytes.length),
    },
  });
