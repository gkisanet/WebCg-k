import {
  type ProgramDesignVersion,
  programDesignVersionSchema,
  saveProgramDesignSchema,
} from "@webcg/contracts";
import type { GraphicApi } from "../../services/api";
import { GraphicWrite } from "../../services/graphic-write";
import type { GraphicMappingTheme } from "./GraphicMappingSurface";

export type GraphicDesignCommand = {
  kind: "link" | "unlink";
  programId: string;
  themeId: string;
  slotId: string;
  graphicId: string;
  revision: number | null;
};
export function graphicMappingTheme(
  design: ProgramDesignVersion,
): GraphicMappingTheme {
  return {
    id: design.id,
    programId: design.programId,
    name: design.title,
    bindings: Object.fromEntries(
      [...design.mappings, ...(design.pendingMappings ?? [])].map((mapping) => [
        mapping.key,
        { graphicId: mapping.graphicId, revision: mapping.revision },
      ]),
    ),
  };
}

/** Only the explicitly selected role changes. Hidden variant/input settings on
 * the same graphic remain intact, so unsupported transitions fail validation
 * rather than silently discarding advanced settings. */
export function graphicDesignSaveBody(
  design: ProgramDesignVersion,
  command: GraphicDesignCommand,
  slotTitle: string,
) {
  const current = programDesignVersionSchema.parse(design);
  if (current.id !== command.themeId || current.programId !== command.programId)
    throw new Error("wrong_design");
  const all = [...current.mappings, ...(current.pendingMappings ?? [])];
  if (new Set(all.map((item) => item.key)).size !== all.length)
    throw new Error("duplicate_mapping_role");
  const existing = all.find((item) => item.key === command.slotId);
  if (command.kind === "unlink" && existing?.graphicId !== command.graphicId)
    throw new Error("mapping_changed");
  const next =
    command.kind === "link"
      ? {
          ...(existing?.graphicId === command.graphicId ? existing : {}),
          key: command.slotId,
          title: existing?.title ?? slotTitle,
          graphicId: command.graphicId,
          revision: command.revision,
        }
      : null;
  function replace<T extends { key: string }>(
    mappings: readonly T[],
    replacement: T | null,
  ): T[] {
    let replaced = false;
    const result = mappings.flatMap((mapping) => {
      if (mapping.key !== command.slotId) return [mapping];
      replaced = true;
      return replacement ? [replacement] : [];
    });
    if (replacement && !replaced) result.push(replacement);
    return result;
  }
  return saveProgramDesignSchema.parse({
    expectedRevision: current.revision,
    title: current.title,
    mappings: replace(
      current.mappings,
      next && next.revision !== null ? next : null,
    ),
    pendingMappings: replace(
      current.pendingMappings ?? [],
      next && next.revision === null ? next : null,
    ),
  });
}

export function graphicDesignSaveResult(
  value: { design: ProgramDesignVersion },
  command: GraphicDesignCommand,
  expectedRevision: number,
  expectedBody?: ReturnType<typeof graphicDesignSaveBody>,
) {
  const design = programDesignVersionSchema.parse(value?.design);
  if (
    design.id !== command.themeId ||
    design.programId !== command.programId ||
    design.revision !== expectedRevision + 1
  )
    throw new Error("wrong_design_response");
  const mapping = [...design.mappings, ...(design.pendingMappings ?? [])].find(
    (item) => item.key === command.slotId,
  );
  if (
    command.kind === "unlink"
      ? !!mapping
      : mapping?.graphicId !== command.graphicId ||
        mapping.revision !== command.revision
  )
    throw new Error("wrong_mapping_response");
  if (expectedBody) {
    const digest = (
      mappings:
        | ProgramDesignVersion["mappings"]
        | NonNullable<ProgramDesignVersion["pendingMappings"]>,
    ) =>
      JSON.stringify(
        mappings.map((item) => ({
          ...item,
          ...(item.fieldBindings
            ? {
                fieldBindings: Object.fromEntries(
                  Object.entries(item.fieldBindings).sort(([a], [b]) =>
                    a.localeCompare(b),
                  ),
                ),
              }
            : {}),
        })),
      );
    if (
      design.title !== expectedBody.title ||
      digest(design.mappings) !== digest(expectedBody.mappings) ||
      digest(design.pendingMappings ?? []) !==
        digest(expectedBody.pendingMappings ?? [])
    )
      throw new Error("wrong_design_snapshot_response");
  }
  return { design };
}

/** The adapter keeps this actor/workspace-owned writer across sidebar tabs. */
export class GraphicDesignWrite {
  private command: GraphicDesignCommand | null = null;
  private expectedRevision = 0;
  private expectedBody: ReturnType<typeof graphicDesignSaveBody> | undefined;
  readonly writer: GraphicWrite<{ design: ProgramDesignVersion }>;
  constructor(api: Pick<GraphicApi, "allowed" | "json" | "request">) {
    this.writer = new GraphicWrite(api, (result) => {
      if (!this.command) throw new Error("missing_design_command");
      return graphicDesignSaveResult(
        result,
        this.command,
        this.expectedRevision,
        this.expectedBody,
      );
    });
  }
  get target() {
    return this.writer.snapshot().pending ? this.command : null;
  }
  execute(
    design: ProgramDesignVersion,
    command: GraphicDesignCommand,
    slotTitle: string,
  ) {
    if (this.writer.snapshot().pending || this.writer.snapshot().busy)
      return Promise.resolve(null);
    const body = graphicDesignSaveBody(design, command, slotTitle);
    this.command = structuredClone(command);
    this.expectedRevision = body.expectedRevision;
    this.expectedBody = structuredClone(body);
    return this.writer.execute(
      "program.design.save",
      `/programs/${encodeURIComponent(command.programId)}/designs/${encodeURIComponent(command.themeId)}`,
      "PUT",
      body,
    );
  }
}
