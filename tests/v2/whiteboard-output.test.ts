import {
  createPlayoutOutputSnapshot,
  cutPlayoutOutputSnapshot,
  editWhiteboardOutput,
  playoutOutputSnapshotKey,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";

const content = {
  name: "판서",
  width: 1920 as const,
  height: 1080 as const,
  strokes: [],
};
const id = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222";
const stroke = {
  id: other,
  tool: "pen" as const,
  color: "#ff0000",
  width: 9,
  points: [{ x: 100, y: 100, pressure: 0.5 }],
};
describe("whiteboard output instance and delta fencing", () => {
  it("updates a suffix, undo/clear, and never mutates the original", () => {
    const on = editWhiteboardOutput(
      undefined,
      { operation: "on", boardId: id, content },
      id,
    );
    const next = editWhiteboardOutput(
      on,
      {
        operation: "edit",
        executionId: id,
        expectedRevision: 1,
        keep: 0,
        strokes: [stroke],
      },
      other,
    );
    expect(on?.content.strokes).toEqual([]);
    expect(next?.revision).toBe(2);
    expect(next?.content.strokes).toEqual([stroke]);
    expect(
      editWhiteboardOutput(
        next,
        {
          operation: "edit",
          executionId: id,
          expectedRevision: 2,
          keep: 0,
          strokes: [],
        },
        other,
      )?.content.strokes,
    ).toEqual([]);
  });
  it("rejects late packets after OFF/new ON and stale revisions", () => {
    const on = editWhiteboardOutput(
      undefined,
      { operation: "on", boardId: id, content },
      id,
    );
    expect(
      editWhiteboardOutput(on, { operation: "off", executionId: id }, other),
    ).toBeUndefined();
    expect(() =>
      editWhiteboardOutput(
        undefined,
        {
          operation: "edit",
          executionId: id,
          expectedRevision: 1,
          keep: 0,
          strokes: [stroke],
        },
        other,
      ),
    ).toThrow();
    expect(() =>
      editWhiteboardOutput(on, { operation: "off", executionId: other }, other),
    ).toThrow();
    expect(() =>
      editWhiteboardOutput(
        on,
        {
          operation: "edit",
          executionId: id,
          expectedRevision: 2,
          keep: 0,
          strokes: [stroke],
        },
        other,
      ),
    ).toThrow();
  });
  it("includes the overlay in the execution hash and removes it on whole-project CUT", () => {
    const empty = createPlayoutOutputSnapshot({
      workspaceId: "space",
      projectId: "project",
      profile: "hd",
    });
    const active = {
      ...empty,
      whiteboard: editWhiteboardOutput(
        undefined,
        { operation: "on", boardId: id, content },
        id,
      ),
    };
    expect(playoutOutputSnapshotKey(active)).not.toBe(
      playoutOutputSnapshotKey(empty),
    );
    expect(cutPlayoutOutputSnapshot(active)).toEqual(empty);
  });
});
