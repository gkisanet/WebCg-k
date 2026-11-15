import { z } from "zod";
import {
  type CuesheetItem,
  isCuesheetOutput,
  isCuesheetSection,
} from "./authoring";
import type { PlayoutProject } from "./playout";
import { playoutSessionIdentitySchema } from "./playout-control";
import type {
  PlayoutExecutionCommand,
  PlayoutExecutionSession,
} from "./playout-execution";
import {
  playoutObservationConfirmation,
  playoutObservationConfirmationSchema,
} from "./playout-observation";
import { readPlayoutSourceOrigin } from "./playout-origin";
import {
  isHtmlPlayoutInput,
  playoutExecutionInstanceId,
} from "./playout-render-input";
import { playoutUsageReference } from "./playout-usage";
import { canonicalJson, graphicReferenceSchema, id, revision } from "./values";

// Keep direct imports compatible after sharing confirmation with PGM monitoring.
export {
  PLAYOUT_OBSERVATION_TTL_MS,
  type PlayoutObservationConfirmation,
  playoutObservationConfirmation,
  playoutObservationConfirmationSchema,
} from "./playout-observation";

const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const cuesheetPlayoutSessionSummarySchema = z.strictObject({
  identity: playoutSessionIdentitySchema,
  sessionRevision: revision.min(1),
  project: z.strictObject({
    id,
    title: z.string().min(1).max(160),
    outlet: z.enum(["1TV", "2TV"]),
    programId: id.nullable(),
    airDate: z.string().nullable(),
    sourceCuesheetId: id,
    importedCuesheetRevision: revision.min(1).nullable(),
  }),
  progress: counter,
  issuedSequence: counter,
  confirmation: playoutObservationConfirmationSchema,
  observed: z.strictObject({
    hash: z.string().regex(/^[0-9a-f]{64}$/),
    sequence: counter,
    bootId: id.nullable(),
    totalOutputCount: counter.max(16),
    layers: z
      .array(
        z.strictObject({
          blockId: id,
          instanceId: id,
          htmlStep: id.nullable().optional(),
          htmlStepLabel: z.string().min(1).max(160).nullable().optional(),
          parentBlockId: id.nullable(),
          sequenceRef: graphicReferenceSchema.extend({
            revision: revision.min(1),
          }),
          sequenceTitle: z.string().min(1).max(160).nullable(),
          projectRevision: revision.min(1),
          preparationId: id,
          sourceItemId: id,
          sourceItemRevision: revision.min(1),
          sourceSectionId: id.nullable(),
          title: z.string().min(1).max(160),
          currentTitle: z.string().max(160).nullable(),
          sourcePresent: z.boolean(),
          sourceChanged: z.boolean(),
          sourceSectionPresent: z.boolean().nullable(),
          startGu: counter.max(100_000),
          widthGu: counter.min(2).max(100_000),
          trackId: id,
        }),
      )
      .max(16),
  }),
  pending: z
    .strictObject({
      id,
      sequence: counter.min(1),
      status: z.enum([
        "accepted",
        "preparing",
        "applied",
        "failed",
        "unconfirmed",
      ]),
      kind: z.enum(["take", "next", "out", "cut", "update", "position"]),
      acceptedAtMs: counter,
    })
    .nullable(),
});
export type CuesheetPlayoutSessionSummary = z.infer<
  typeof cuesheetPlayoutSessionSummarySchema
>;
export const cuesheetPlayoutStatusSchema = z.strictObject({
  workspaceId: id,
  cuesheetId: id,
  cuesheetRevision: revision.min(1),
  serverNowMs: counter,
  sessions: z.array(cuesheetPlayoutSessionSummarySchema).max(25),
  nextCursor: id.nullable(),
});
export type CuesheetPlayoutStatus = z.infer<typeof cuesheetPlayoutStatusSchema>;

/** Minimal read projection of actual observations. Selection, desired output, latest
 * project edits and row order never manufacture an on-air marker. */
export function buildCuesheetPlayoutSession({
  cuesheetId,
  items,
  project,
  session,
  serverNowMs,
  rendererAuthorized,
  pendingCommand,
}: {
  cuesheetId: string;
  items: CuesheetItem[];
  project: PlayoutProject;
  session: PlayoutExecutionSession;
  serverNowMs: number;
  rendererAuthorized: boolean;
  pendingCommand: PlayoutExecutionCommand | null;
}): CuesheetPlayoutSessionSummary {
  if (
    session.identity.workspaceId !== project.workspaceId ||
    session.identity.projectId !== project.id ||
    items.some(
      (item) =>
        item.workspaceId !== project.workspaceId ||
        item.cuesheetId !== cuesheetId,
    )
  )
    throw new Error("cuesheet_playout_identity_mismatch");
  if (
    session.pendingCommandId !== (pendingCommand?.id ?? null) ||
    (pendingCommand &&
      (pendingCommand.snapshot.workspaceId !== project.workspaceId ||
        pendingCommand.snapshot.projectId !== project.id ||
        pendingCommand.snapshot.profile !== session.identity.profile))
  )
    throw new Error("cuesheet_playout_pending_mismatch");
  const current = new Map(
    items.filter(isCuesheetOutput).map((item) => [item.id, item]),
  );
  const sections = new Set(
    items.filter(isCuesheetSection).map((item) => item.id),
  );
  const layers = session.observed.snapshot.layers
    .filter((layer) => {
      const origin = readPlayoutSourceOrigin(layer.block);
      return (
        origin.kind === "cue" &&
        origin.workspaceId === project.workspaceId &&
        origin.cuesheetId === cuesheetId
      );
    })
    .map((layer) => {
      const origin = readPlayoutSourceOrigin(layer.block);
      if (origin.kind !== "cue" || layer.block.sourceItemRevision === null)
        throw new Error("cuesheet_playout_source_mismatch");
      const source = current.get(origin.sourceItemId);
      const input = layer.input;
      return {
        blockId: layer.blockId,
        instanceId: playoutExecutionInstanceId(layer.block),
        htmlStep: isHtmlPlayoutInput(layer.input) ? layer.input.step : null,
        htmlStepLabel: isHtmlPlayoutInput(input)
          ? input.document.steps.find((step) => step.id === input.step)
              ?.label || input.step
          : null,
        parentBlockId: layer.parentBlockId,
        sequenceRef: layer.sequenceRef,
        sequenceTitle:
          project.sequences.find(
            (sequence) => sequence.id === layer.sequenceRef.id,
          )?.title ?? null,
        projectRevision: layer.projectRevision,
        preparationId: layer.preparationId,
        sourceItemId: origin.sourceItemId,
        sourceItemRevision: layer.block.sourceItemRevision,
        sourceSectionId: layer.block.sourceSectionId,
        title: layer.block.usage.title,
        currentTitle: source?.title ?? null,
        sourcePresent: !!source,
        sourceChanged:
          !!source &&
          (source.revision !== layer.block.sourceItemRevision ||
            canonicalJson(playoutUsageReference(source)) !==
              canonicalJson(playoutUsageReference(layer.block.usage))),
        sourceSectionPresent:
          layer.block.sourceSectionId === null
            ? null
            : sections.has(layer.block.sourceSectionId),
        startGu: layer.block.startGu,
        widthGu: layer.block.widthGu,
        trackId: layer.block.trackId,
      };
    });
  return cuesheetPlayoutSessionSummarySchema.parse({
    identity: session.identity,
    sessionRevision: session.revision,
    project: {
      id: project.id,
      title: project.title,
      outlet: project.outlet,
      programId: project.programId,
      airDate: project.airDate,
      sourceCuesheetId: project.source.cuesheetId,
      importedCuesheetRevision:
        project.source.cuesheetId === cuesheetId
          ? project.source.revision
          : null,
    },
    progress: session.progress,
    issuedSequence: session.sequence,
    confirmation: playoutObservationConfirmation(
      session,
      serverNowMs,
      rendererAuthorized,
    ),
    observed: {
      hash: session.observed.hash,
      sequence: session.observed.sequence,
      bootId: session.observed.bootId,
      totalOutputCount: session.observed.snapshot.layers.length,
      layers,
    },
    pending: pendingCommand
      ? {
          id: pendingCommand.id,
          sequence: pendingCommand.sequence,
          status: pendingCommand.status,
          kind: pendingCommand.action.kind,
          acceptedAtMs: pendingCommand.acceptedAtMs,
        }
      : null,
  });
}
