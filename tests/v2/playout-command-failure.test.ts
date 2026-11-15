import { createHash } from "node:crypto";
import {
  createPlayoutOutputSnapshot,
  type PlayoutExecutionCommand,
  playoutExecutionCommandSchema,
  playoutOutputSnapshotKey,
  playoutRendererFailedSchema,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { outputFailureDetail } from "../../apps/renderer/src/output-failure";
import { describeCommandFailure } from "../../apps/studio/src/features/playout/command-failure";

const NOW = Date.UTC(2026, 9, 13, 6, 31, 42);
function command(
  overrides: Partial<PlayoutExecutionCommand> = {},
): PlayoutExecutionCommand {
  const snapshot = createPlayoutOutputSnapshot({
    workspaceId: "space",
    projectId: "project",
    profile: "hd",
  });
  return playoutExecutionCommandSchema.parse({
    id: "command",
    sequence: 1,
    actorId: "actor",
    controllerId: "controller",
    epoch: 1,
    authorityRevision: 1,
    action: { kind: "take", preparationId: "prep", digest: "3".repeat(64) },
    status: "failed",
    acceptedAtMs: NOW - 1_000,
    expiresAtMs: NOW + 14_000,
    snapshotHash: createHash("sha256")
      .update(playoutOutputSnapshotKey(snapshot))
      .digest("hex"),
    snapshot,
    rendererBootId: null,
    rendererGeneration: null,
    readyAtMs: null,
    applyUntilMs: null,
    appliedAtMs: null,
    failedAtMs: NOW,
    reason: "render_failed",
    ...overrides,
  });
}
const report = {
  bootId: "boot",
  generation: 1,
  commandId: "command",
  sequence: 1,
  snapshotHash: "a".repeat(64),
  reason: "render_failed",
};

describe("renderer preparation failure detail", () => {
  it("reports the first coded diagnostic with bounded text", () => {
    expect(
      outputFailureDetail({
        reason: "output_native_layer_failed",
        diagnostics: [
          {
            code: "image_resolution_insufficient",
            path: "elements.0.source",
            message: " 요구 1144×148, crop 928×120 pixels ",
          },
        ],
      }),
    ).toEqual({
      code: "image_resolution_insufficient",
      message: "요구 1144×148, crop 928×120 pixels",
    });
    expect(
      outputFailureDetail({
        diagnostics: [{ code: "x", path: "p", message: "m".repeat(300) }],
      })?.message,
    ).toHaveLength(200);
  });
  it("falls back to a code-shaped reason and never forwards raw exception text", () => {
    expect(
      outputFailureDetail({ reason: "output_render_budget_exceeded" }),
    ).toEqual({ code: "output_render_budget_exceeded" });
    expect(
      outputFailureDetail({
        reason: "image_fetch_failed: elements.0: https://example.test/a",
      }),
    ).toEqual({ code: "image_fetch_failed" });
    expect(outputFailureDetail({ reason: "Failed to fetch" })).toBeUndefined();
    expect(
      outputFailureDetail({
        reason: "TypeError: x",
        diagnostics: [{ code: "Bad Code", path: "p", message: "m" }],
      }),
    ).toBeUndefined();
  });
  it("accepts the optional detail in the report and in stored commands", () => {
    expect(
      playoutRendererFailedSchema.safeParse({
        ...report,
        detail: { code: "image_resolution_insufficient", message: "요구" },
      }).success,
    ).toBe(true);
    expect(
      playoutRendererFailedSchema.safeParse({
        ...report,
        detail: { code: "Image Resolution" },
      }).success,
    ).toBe(false);
    expect(
      playoutRendererFailedSchema.safeParse({
        ...report,
        detail: { code: "x", message: "" },
      }).success,
    ).toBe(false);
    // Commands stored before details existed have no key at all.
    expect(command().detail).toBeUndefined();
    expect(command({ detail: null }).detail).toBeNull();
  });
});

describe("command failure explanation", () => {
  it("explains a rejected upscale with the required and available pixels", () => {
    const result = describeCommandFailure(
      command({
        detail: {
          code: "image_resolution_insufficient",
          message: "요구 1144×1077.4310344827586, crop 928×874 pixels",
        },
      }),
    );
    expect(result).toMatchObject({
      title: "명령 실패 이유",
      reason:
        "사진 해상도가 출력 크기보다 작습니다. 송출 화면은 사진을 늘려서 내보내지 않습니다.",
      detail: "필요 1144×1078px · 사진 영역 928×874px",
      outcome: null,
      hint: "더 큰 사진으로 바꾸거나 그래픽에서 사진 칸을 줄이세요.",
    });
    expect(result?.summary.startsWith("TAKE · ")).toBe(true);
  });
  it("keeps the renderer category and shows an unknown code verbatim", () => {
    const result = describeCommandFailure(
      command({ detail: { code: "output_stage_context_lost" } }),
    );
    expect(result?.reason).toBe("출력 창이 그래픽을 준비하지 못했습니다.");
    expect(result?.detail).toBe("세부 코드: output_stage_context_lost");
  });
  it("tells whether an unconfirmed command could have reached the screen", () => {
    const lapsed = describeCommandFailure(
      command({
        status: "unconfirmed",
        reason: "expired_or_fenced",
        failedAtMs: null,
      }),
    );
    expect(lapsed).toMatchObject({
      title: "적용 확인 불가 이유",
      outcome: "화면에는 반영되지 않았습니다.",
      hint: "출력 창이 열려 있는지 확인하고, 닫혔으면 출력 창을 다시 여세요.",
    });
    const readied = describeCommandFailure(
      command({
        status: "unconfirmed",
        reason: "lease_changed",
        failedAtMs: null,
        readyAtMs: NOW - 500,
      }),
    );
    expect(readied?.reason).toBe("조작권이 바뀌어 명령을 취소했습니다.");
    expect(readied?.outcome).toContain("화면 반영 여부를 확인하지 못했습니다");
  });
  it("has nothing to explain for pending or applied commands", () => {
    for (const status of ["accepted", "preparing", "applied"] as const)
      expect(
        describeCommandFailure(command({ status, failedAtMs: null })),
      ).toBeNull();
  });
});
