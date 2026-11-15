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
