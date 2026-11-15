import type { SectionWorkflow, WorkflowCatalog } from "@webcg/contracts";
import { expect, it, vi } from "vitest";
import {
  canReviewSubmission,
  readyForSubmission,
  stepStatus,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-handoff";
import type { GraphicApi } from "../../apps/studio/src/services/api";
import { CuesheetWrite } from "../../apps/studio/src/services/cuesheet-write";

function section(): SectionWorkflow {
  const actor = { id: "reporter", label: "기자", at: "2026-10-02T00:00:00Z" };
  const fingerprints = {
    request: "r",
    graphics: "g",
    data: "d",
    finish: "f",
    review: "v",
  };
  return {
    sectionId: "section",
    createdBy: null,
    dataEditedBy: null,
    graphicEditedBy: null,
    fingerprint: "source",
    fingerprints,
    steps: Object.fromEntries(
      Object.entries(fingerprints).map(([name, fingerprint]) => [
        name,
        { revision: 1, state: "done", actor, fingerprint },
      ]),
    ),
    handoff: {
      revision: 1,
      requestRevision: 1,
      body: "의뢰",
      attachments: [],
      assignee: null,
      updatedBy: actor,
      review: null,
      submission: {
        revision: 1,
        actor,
        fingerprint: "source",
        valid: true,
        requestRevision: 1,
        body: "의뢰",
        attachments: [],
        items: [],
      },
    },
  };
}
it("stale stage confirmations and invalid submissions cannot enable approval even if their state says done", () => {
  const work = section();
  expect(readyForSubmission(work)).toBe(true);
  expect(canReviewSubmission(work)).toBe(true);
  work.fingerprints.data = "changed";
  expect(stepStatus(work, "data")).toBe("재확인 필요");
  expect(readyForSubmission(work)).toBe(false);
  expect(canReviewSubmission(work)).toBe(false);
  work.fingerprints.data = "d";
  if (work.handoff?.submission) work.handoff.submission.valid = false;
  expect(canReviewSubmission(work)).toBe(false);
  if (work.handoff?.submission) work.handoff.submission.valid = true;
  work.fingerprint = "new source";
  expect(canReviewSubmission(work)).toBe(false);
});
it("handoff response loss replays the immutable workflow request, never a generic cuesheet save or unsupported receipt lookup", async () => {
  const result: WorkflowCatalog = {
    cuesheetRevision: 2,
    sections: [section()],
  };
  const json = vi
    .fn<GraphicApi["json"]>()
    .mockRejectedValueOnce(new TypeError("lost"))
    .mockResolvedValue(result);
  const request = vi.fn<GraphicApi["request"]>();
  const writer = new CuesheetWrite<WorkflowCatalog>({
    json: json as GraphicApi["json"],
    request: request as GraphicApi["request"],
    allowed: () => true,
  });
  const body = {
    action: "request",
    body: "original",
    attachments: [{ id: "photo", revision: 1 }],
    expectedRevision: 0,
    fingerprint: "source",
  };
  await writer.execute(
    "/cuesheets/cue/workflow/section/handoff",
    "PUT",
    body,
    "cuesheet.handoff",
  );
  body.body = "later";
  body.attachments = [];
  expect(await writer.recover()).toEqual(result);
  expect(request).not.toHaveBeenCalled();
  expect(json.mock.calls[1]).toEqual(json.mock.calls[0]);
  expect(json.mock.calls[1]?.[2]).toMatchObject({
    body: "original",
    attachments: [{ id: "photo", revision: 1 }],
  });
});
