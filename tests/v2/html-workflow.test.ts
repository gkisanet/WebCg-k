import { createHash } from "node:crypto";
import {
  buildPlayoutOutputCandidate,
  isHtmlPlayoutInput,
  parsePlayoutOutputPreparation,
  playoutOutputPreparationPayload,
  preparePlayoutOutputSchema,
  updatePlayoutOutputSnapshot,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import {
  htmlWorkingKey,
  htmlWorkingUsage,
} from "../../apps/studio/src/features/playout/html-workflow";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

function staged() {
  const f = htmlTransitionFixture();
  const htmlPreview = {
    inputs: { headline: "PVW에서 바꾼 값" },
    step: "second",
  };
  const candidate = buildPlayoutOutputCandidate(
    f.project,
    { ...f.request, htmlPreview },
    f.materials,
  );
  const payload = { candidate, assets: [] };
  const preparation = parsePlayoutOutputPreparation({
    ...f.preparation,
    ...payload,
    digest: createHash("sha256")
      .update(playoutOutputPreparationPayload(payload))
      .digest("hex"),
  });
  return { f, preparation };
}

it("freezes the exact personal PVW values and selected step without writing the project or publication", () => {
  const { f, preparation } = staged();
  expect(preparation.candidate.layers[0]?.input).toMatchObject({
    data: { headline: "PVW에서 바꾼 값" },
    step: "second",
  });
  expect(f.block.usage).toMatchObject({
    htmlInputs: { headline: "HTML 자체 모션" },
    htmlStep: "first",
  });
  expect(f.publication.document.values.headline).toBe("HTML 자체 모션");
  expect(preparation.candidate.project.revision).toBe(f.project.revision);
});

it("rejects personal input on a position request and invalid fields/steps before output", () => {
  expect(
    preparePlayoutOutputSchema.safeParse({
      expectedRevision: 1,
      sequenceId: "s",
      positionGu: 0,
      profile: "hd",
      htmlPreview: { inputs: {}, step: "first" },
    }).success,
  ).toBe(false);
  const f = htmlTransitionFixture();
  for (const htmlPreview of [
    { inputs: { notAField: 12 }, step: "first" },
    { inputs: { headline: "ok" }, step: "missing" },
  ]) {
    expect(() =>
      buildPlayoutOutputCandidate(
        f.project,
        { ...f.request, htmlPreview },
        f.materials,
      ),
    ).toThrow();
  }
});

it("applies staged values and goto in one snapshot while retaining execution identity and legacy update semantics", () => {
  const { f, preparation } = staged();
  const layer = f.snapshot.layers[0];
  if (!layer) throw Error("fixture");
  layer.executionId = "same-runtime";
  const legacy = updatePlayoutOutputSnapshot(f.snapshot, preparation);
  expect(legacy.layers[0]?.input).toMatchObject({
    data: { headline: "PVW에서 바꾼 값" },
    step: "first",
  });
  const next = updatePlayoutOutputSnapshot(f.snapshot, preparation, {
    applyHtmlStep: true,
  });
  expect(next.layers[0]?.input).toMatchObject({
    data: { headline: "PVW에서 바꾼 값" },
    step: "second",
  });
  expect(next.layers[0]?.executionId).toBe("same-runtime");
  expect(next.paintOrder).toEqual(f.snapshot.paintOrder);
  expect(f.snapshot.layers[0]?.input).toMatchObject({
    data: { headline: "HTML 자체 모션" },
    step: "first",
  });
});

it("uses confirmed runtime values as the shared base and overlays one personal working copy", () => {
  const { f, preparation } = staged();
  const live = updatePlayoutOutputSnapshot(f.snapshot, preparation, {
    applyHtmlStep: true,
  }).layers[0];
  if (!live || !isHtmlPlayoutInput(live.input)) throw Error("fixture");
  const base = htmlWorkingUsage(f.block, live);
  expect(base).toMatchObject({
    htmlInputs: { headline: "PVW에서 바꾼 값" },
    htmlStep: "second",
  });
  const item = { ...base, htmlInputs: { headline: "다음 준비" } };
  expect(
    htmlWorkingUsage(f.block, live, {
      base,
      item,
      revision: f.project.revision,
    }),
  ).toEqual(item);
  expect(htmlWorkingKey(f.publication, item)).not.toBe(
    htmlWorkingKey(f.publication, base),
  );
  expect(htmlWorkingUsage(f.block, live)).toEqual(base);
});

it("preserves standby JSONB after PGM OUT, respects 3-tier priority, and falls back safely on schema changes", () => {
  const f = htmlTransitionFixture();
  const standby = {
    htmlInputs: { headline: "PGM에서 내려온 대기 값" },
    htmlStep: "second",
    publicationRef: f.publication.document
      ? { id: f.publication.id, revision: f.publication.revision }
      : { id: "x", revision: 1 },
  };
  // 1. When layer is undefined (after OUT/hide), standby JSONB is preserved over project source.
  const fromStandby = htmlWorkingUsage(
    f.block,
    undefined,
    undefined,
    standby,
    f.publication,
  );
  expect(fromStandby).toMatchObject({
    htmlInputs: { headline: "PGM에서 내려온 대기 값" },
    htmlStep: "second",
  });

  // 2. Active PGM layer takes precedence over standby, and personal draft overrides both.
  const activeLayer = f.snapshot.layers[0];
  if (!activeLayer || !isHtmlPlayoutInput(activeLayer.input))
    throw Error("fixture layer missing");
  const fromLayer = htmlWorkingUsage(
    f.block,
    activeLayer,
    undefined,
    standby,
    f.publication,
  );
  expect(fromLayer).toMatchObject({
    htmlInputs: { headline: "HTML 자체 모션" },
    htmlStep: "first",
  });
  const draftItem = {
    ...fromStandby,
    htmlInputs: { headline: "로컬 초안 최우선" },
  };
  expect(
    htmlWorkingUsage(
      f.block,
      activeLayer,
      { base: fromLayer, item: draftItem, revision: f.project.revision },
      standby,
      f.publication,
    ),
  ).toEqual(draftItem);

  // 3. Schema evolution safety: unknown fields, wrong types, and missing steps fall back safely.
  const evolvedStandby = {
    htmlInputs: {
      headline: 12345 as unknown as string, // type mismatch for text field
      removedField: "무시되어야 함",
    },
    htmlStep: "non-existent-step",
    publicationRef: { id: f.publication.id, revision: f.publication.revision },
  };
  const safe = htmlWorkingUsage(
    f.block,
    undefined,
    undefined,
    evolvedStandby,
    f.publication,
  );
  expect(safe).toEqual(f.block.usage);
});
