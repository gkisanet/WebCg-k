import { describe, expect, it } from "vitest";
import { publicationReviewMatches } from "../../apps/studio/src/connected/graphic-editor/graphic-publication-review";
import type { PublicationPreparation } from "../../apps/studio/src/services/api";
import { nativeMotionFixture } from "./fixtures/native-motion";

const draft = {
  id: "draft",
  revision: 3,
  title: "개인 원본",
  nextPublication: 2,
};
const candidate = (): PublicationPreparation => ({
  draftId: draft.id,
  draftRevision: draft.revision,
  title: draft.title,
  publicationRevision: draft.nextPublication,
  candidateDigest: "a".repeat(64),
  assets: [
    {
      id: "photo",
      revision: 1,
      kind: "image",
      name: "방송 사진",
      sha256: "b".repeat(64),
      byteLength: 100,
      workspaceUsable: false,
    },
  ],
});
describe("private publication review identity", () => {
  it("accepts the exact current candidate, including a no-asset publication", () => {
    expect(publicationReviewMatches(candidate(), draft)).toBe(true);
    expect(
      publicationReviewMatches({ ...candidate(), assets: [] }, draft),
    ).toBe(true);
  });
  it.each([
    { draftId: "another" },
    { draftRevision: 4 },
    { title: "변경된 제목" },
    { publicationRevision: 3 },
    { candidateDigest: "unreviewed" },
  ])("rejects a stale or unreviewed candidate %j", (patch) => {
    expect(publicationReviewMatches({ ...candidate(), ...patch }, draft)).toBe(
      false,
    );
  });
  it("rejects duplicate dependencies and malformed asset integrity data", () => {
    const value = candidate();
    const first = value.assets[0];
    if (!first) throw new Error("fixture dependency missing");
    value.assets.push({ ...first });
    expect(publicationReviewMatches(value, draft)).toBe(false);
    const bad = candidate();
    const malformed = bad.assets[0];
    if (!malformed) throw new Error("fixture dependency missing");
    malformed.sha256 = "invalid";
    expect(publicationReviewMatches(bad, draft)).toBe(false);
  });
});

it("rejects a motion inspection candidate whose source differs from its review receipt", () => {
  const { request } = nativeMotionFixture();
  const publication = request.publication;
  const identity = {
    id: publication.sourceDraft.id,
    revision: publication.sourceDraft.revision,
    title: publication.metadata.title,
    nextPublication: publication.definition.revision,
  };
  const value: PublicationPreparation = {
    ...candidate(),
    draftId: identity.id,
    draftRevision: identity.revision,
    title: identity.title,
    publicationRevision: identity.nextPublication,
    motionCandidate: publication,
  };
  expect(publicationReviewMatches(value, identity)).toBe(true);
  publication.sourceDraft.revision++;
  expect(publicationReviewMatches(value, identity)).toBe(false);
});
