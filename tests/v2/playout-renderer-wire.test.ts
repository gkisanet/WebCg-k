import {
  decodePreparedRendererSync,
  encodePreparedRendererSync,
  PreparedSnapshotMissing,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import { rendererSyncFixture as fixture } from "./fixtures/renderer-sync";

it("round-trips only explicitly known immutable frames and reduces the actual JSON body", () => {
  const { sync, known } = fixture();
  const wire = encodePreparedRendererSync(
    sync,
    known.map((v) => v.hash),
  );
  expect(wire).toHaveProperty("format", "prepared-v1");
  expect(wire.session.desired).not.toHaveProperty("snapshot");
  expect(JSON.stringify(wire).length).toBeLessThan(
    JSON.stringify(sync).length / 2,
  );
  expect(decodePreparedRendererSync(wire, known)).toEqual(sync);
});
it("keeps full sync for missing references, cold preparation, restores and unnegotiated clients", () => {
  const { sync, known } = fixture();
  expect(encodePreparedRendererSync(sync, [])).toBe(sync);
  expect(decodePreparedRendererSync(sync, [])).toEqual(sync);
  const cold = structuredClone(sync);
  if (cold.directive.kind !== "command") throw Error("fixture");
  delete cold.directive.permit;
  expect(
    encodePreparedRendererSync(
      cold,
      known.map((v) => v.hash),
    ),
  ).toBe(cold);
});
it("fails closed on missing/replaced snapshots, wrong scope and malformed metadata", () => {
  const { sync, known } = fixture();
  const wire = encodePreparedRendererSync(
    sync,
    known.map((v) => v.hash),
  );
  expect(() => decodePreparedRendererSync(wire, [])).toThrow(
    PreparedSnapshotMissing,
  );
  expect(() =>
    decodePreparedRendererSync(
      { ...wire, session: { ...wire.session, progress: 999 } },
      known,
    ),
  ).toThrow();
  const cross = structuredClone(known);
  if (!cross[0]) throw Error("fixture");
  cross[0].snapshot.workspaceId = "other";
  expect(() => decodePreparedRendererSync(wire, cross)).toThrow();
});
