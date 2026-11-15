import { z } from "zod";
import { authoringSceneSchema } from "./authoring-scene";
import {
  exposedGraphicPropertySchema,
  graphicDefinitionSchema,
  graphicInstanceSchema,
  MAX_GRAPHIC_PROPERTIES,
  resolveGraphicInstanceDocument,
} from "./graphics";
import {
  type HtmlCuesheetUsage,
  htmlCuesheetUsageSchema,
} from "./html-cuesheet";
import {
  MAX_SCENE_FIELDS,
  MAX_SCENE_NODES,
  renderInputSchema,
  type SceneDocument,
  walkElements,
} from "./scene";
import { staticEditorSourceSchema } from "./static-editor";
import {
  staticEditorMetadataError,
  staticEditorProjectionError,
} from "./static-editor-compile";
import {
  editorExposedPropertySchema,
  MAX_EDITOR_PROPERTIES,
} from "./static-editor-overrides";
import { canonicalJson, id, revision } from "./values";

const reference = z.strictObject({ id, revision });
const uniqueIds = (values: string[]) => new Set(values).size === values.length;
const metadata = z.strictObject({
  title: z.string().min(1).max(160),
  programIds: z.array(id).max(128).refine(uniqueIds, "프로그램 ID 중복"),
  purposeRef: z.strictObject({ programId: id, id }).nullable(),
});
const form = z
  .array(
    z.strictObject({
      fieldId: id,
      help: z.string().max(2000),
      semanticId: id.nullable(),
    }),
  )
  .max(MAX_SCENE_FIELDS)
  .refine(
    (rows) => uniqueIds(rows.map((row) => row.fieldId)),
    "폼 필드 ID 중복",
  )
  .refine(
    (rows) =>
      uniqueIds(
        rows.flatMap((row) =>
          row.semanticId === null ? [] : [row.semanticId],
        ),
      ),
    "같은 용도의 필드 의미 ID 중복",
  );
const elementMetadata = z
  .array(
    z.strictObject({
      nodeId: id,
      label: z.string().min(1).max(160),
      locked: z.boolean(),
    }),
  )
  .max(MAX_SCENE_NODES)
  .refine(
    (rows) => uniqueIds(rows.map((row) => row.nodeId)),
    "요소 표시 ID 중복",
  );
const boundedData = renderInputSchema.shape.data.refine(
  (data) => Object.keys(data.values).length <= MAX_SCENE_FIELDS,
  "필드 값 한도 초과",
);

export const graphicDraftSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    workspaceId: id,
    id,
    revision,
    graphicId: id,
    basePublication: reference.nullable(),
    metadata,
    scene: authoringSceneSchema,
    editorSource: staticEditorSourceSchema.optional(),
    form,
    elementMetadata,
    exposedProperties: z
      .array(exposedGraphicPropertySchema)
      .max(MAX_GRAPHIC_PROPERTIES),
    editorExposedProperties: z
      .array(editorExposedPropertySchema)
      .max(MAX_EDITOR_PROPERTIES)
      .optional(),
  })
  .superRefine((draft, context) => {
    if (draft.editorSource) {
      const error = staticEditorProjectionError(
        draft.editorSource,
        draft.scene,
      );
      if (error)
        context.addIssue({
          code: "custom",
          path: ["editorSource"],
          message: error,
        });
      const labelError = staticEditorMetadataError(
        draft.editorSource,
        draft.elementMetadata,
      );
      if (labelError)
        context.addIssue({
          code: "custom",
          path: ["elementMetadata"],
          message: labelError,
        });
    }
    if (draft.basePublication && draft.basePublication.id !== draft.graphicId)
      context.addIssue({
        code: "custom",
        path: ["basePublication"],
        message: "다른 원본의 게시본을 초안 기준으로 사용할 수 없습니다.",
      });
  });
export type GraphicDraft = z.infer<typeof graphicDraftSchema>;

export interface AuthoringDiagnostic {
  code:
    | "definition_invalid"
    | "form_invalid"
    | "element_metadata_invalid"
    | "bound_formatting"
    | "unbound_field";
  severity: "error" | "warning";
  path: (string | number)[];
  message: string;
}

function metadataDiagnostics(value: {
  scene: SceneDocument;
  form: z.infer<typeof form>;
  elementMetadata: z.infer<typeof elementMetadata>;
  metadata: z.infer<typeof metadata>;
}): AuthoringDiagnostic[] {
  const diagnostics: AuthoringDiagnostic[] = [];
  const add = (
    code: AuthoringDiagnostic["code"],
    path: (string | number)[],
    message: string,
  ) => diagnostics.push({ code, severity: "error", path, message });
  const fields = new Set(value.scene.fields.map((field) => field.id));
  const listed = new Set(value.form.map((row) => row.fieldId));
  value.form.forEach((row, index) => {
    if (!fields.has(row.fieldId))
      add(
        "form_invalid",
        ["form", index, "fieldId"],
        "폼에 원본에 없는 필드가 있습니다.",
      );
    if (row.semanticId !== null && value.metadata.purposeRef === null)
      add(
        "form_invalid",
        ["form", index, "semanticId"],
        "필드 의미는 명시된 그래픽 용도 안에서만 연결합니다.",
      );
  });
  for (const field of fields)
    if (!listed.has(field))
      add("form_invalid", ["form"], `입력 폼에서 빠진 필드: ${field}`);
  const nodes = new Set<string>();
  const bound = new Set<string>();
  for (const { node, path } of walkElements(value.scene.elements)) {
    nodes.add(node.id);
    if (
      (node.type === "text" || node.type === "image") &&
      node.fieldId !== null
    )
      bound.add(node.fieldId);
    if (
      node.type === "text" &&
      node.fieldId !== null &&
      node.textFormatting !== null
    ) {
      if (node.appearance?.contentDefault === "node" && node.appearance.text)
        diagnostics.push({
          code: "bound_formatting",
          severity: "warning",
          path: ["scene", ...path, "textFormatting"],
          message:
            "방송 문구가 변경되면 부분 서식의 적용 범위를 다시 확인해야 합니다.",
        });
      else
        add(
          "bound_formatting",
          ["scene", ...path, "textFormatting"],
          "필드 문구의 부분 서식은 시험 사례에 보존하고 원본에서는 분리해야 합니다.",
        );
    }
  }
  value.elementMetadata.forEach((row, index) => {
    if (!nodes.has(row.nodeId))
      add(
        "element_metadata_invalid",
        ["elementMetadata", index, "nodeId"],
        "표시 정보의 요소가 없습니다.",
      );
  });
  for (const field of fields)
    if (!bound.has(field))
      diagnostics.push({
        code: "unbound_field",
        severity: "warning",
        path: ["form"],
        message: `연결 요소가 없는 필드: ${field}`,
      });
  return diagnostics;
}

function definitionOf(draft: GraphicDraft, publicationRevision: number) {
  return {
    schemaVersion: 1 as const,
    id: draft.graphicId,
    revision: publicationRevision,
    base: draft.scene,
    ...(draft.editorSource ? { editorSource: draft.editorSource } : {}),
    variants: [],
    exposedProperties: draft.exposedProperties,
    ...(draft.editorExposedProperties
      ? { editorExposedProperties: draft.editorExposedProperties }
      : {}),
  };
}

export function parseGraphicDraft(value: unknown): GraphicDraft {
  return graphicDraftSchema.parse(value);
}

/** Structural publication readiness only: no font loading, render proof, permissions or storage. */
export function inspectGraphicDraft(value: unknown): AuthoringDiagnostic[] {
  const draft = parseGraphicDraft(value);
  const diagnostics = metadataDiagnostics(draft);
  const parsed = graphicDefinitionSchema.safeParse(definitionOf(draft, 0));
  if (!parsed.success)
    diagnostics.push(
      ...parsed.error.issues.map((issue) => ({
        code: "definition_invalid" as const,
        severity: "error" as const,
        path: issue.path.map((part) =>
          typeof part === "number" ? part : String(part),
        ),
        message: issue.message,
      })),
    );
  return diagnostics;
}

export const graphicPublicationSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    workspaceId: id,
    sourceDraft: reference,
    metadata,
    definition: graphicDefinitionSchema.refine(
      (definition) => definition.variants.length === 0,
      "첫 제작 계약은 기본 구도 하나만 지원합니다.",
    ),
    form,
    elementMetadata,
  })
  .superRefine((publication, context) => {
    if (publication.definition.editorSource) {
      const error = staticEditorMetadataError(
        publication.definition.editorSource,
        publication.elementMetadata,
      );
      if (error)
        context.addIssue({
          code: "custom",
          path: ["elementMetadata"],
          message: error,
        });
    }
    for (const diagnostic of metadataDiagnostics({
      ...publication,
      scene: publication.definition.base,
    }))
      if (diagnostic.severity === "error")
        context.addIssue({
          code: "custom",
          path: diagnostic.path,
          message: diagnostic.message,
        });
  });
export type GraphicPublication = z.infer<typeof graphicPublicationSchema>;
export function parseGraphicPublication(value: unknown): GraphicPublication {
  return graphicPublicationSchema.parse(value);
}

/** Produces a detached candidate. The service must authorize, test and atomically publish it. */
export function prepareGraphicPublication(
  value: unknown,
  expectedDraftRevision: number,
  publicationRevision: number,
): GraphicPublication {
  return publicationCandidate(
    value,
    expectedDraftRevision,
    publicationRevision,
  );
}

/** Read-only inspection candidate. Never use this to authorize a publication write. */
export function prepareGraphicPublicationPreview(
  value: unknown,
  expectedDraftRevision: number,
  publicationRevision: number,
): GraphicPublication {
  return publicationCandidate(
    value,
    expectedDraftRevision,
    publicationRevision,
  );
}

function publicationCandidate(
  value: unknown,
  expectedDraftRevision: number,
  publicationRevision: number,
): GraphicPublication {
  const draft = parseGraphicDraft(value);
  revision.parse(expectedDraftRevision);
  revision.parse(publicationRevision);
  if (draft.revision !== expectedDraftRevision)
    throw new Error("draft_revision_conflict: 검사 대상 초안이 바뀌었습니다.");
  if (publicationRevision <= (draft.basePublication?.revision ?? 0))
    throw new Error(
      "publication_revision_conflict: 새 게시 revision이 필요합니다.",
    );
  const errors = inspectGraphicDraft(draft).filter(
    (issue) => issue.severity === "error",
  );
  if (errors.length)
    throw new z.ZodError(
      errors.map((issue) => ({
        code: "custom",
        path: issue.path,
        message: `${issue.code}: ${issue.message}`,
      })),
    );
  return parseGraphicPublication({
    schemaVersion: 1,
    workspaceId: draft.workspaceId,
    sourceDraft: { id: draft.id, revision: draft.revision },
    metadata: draft.metadata,
    definition: definitionOf(draft, publicationRevision),
    form: draft.form,
    elementMetadata: draft.elementMetadata,
  });
}

/** Pure conditional replacement, not database save or an authority check. */
export function applyGraphicDraftEdit(
  currentValue: unknown,
  nextValue: unknown,
  expectedRevision: number,
): GraphicDraft {
  const current = parseGraphicDraft(currentValue);
  const next = parseGraphicDraft(nextValue);
  revision.parse(expectedRevision);
  if (
    current.revision !== expectedRevision ||
    next.revision !== expectedRevision
  )
    throw new Error("draft_revision_conflict: 오래된 초안입니다.");
  if (current.revision === Number.MAX_SAFE_INTEGER)
    throw new Error("revision_exhausted");
  for (const key of ["workspaceId", "id", "graphicId"] as const)
    if (current[key] !== next[key]) throw new Error("draft_identity_mismatch");
  if (
    current.scene.id !== next.scene.id ||
    canonicalJson(current.basePublication) !==
      canonicalJson(next.basePublication)
  )
    throw new Error("draft_baseline_mismatch");
  return parseGraphicDraft({ ...next, revision: current.revision + 1 });
}

export const graphicUsageSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    workspaceId: id,
    cuesheetId: id,
    id,
    revision,
    title: z.string().min(1).max(160),
    parentId: id.nullable(),
    instance: graphicInstanceSchema,
    data: boundedData,
    motionStep: id.optional(),
  })
  .superRefine((usage, context) => {
    if (usage.parentId === usage.id)
      context.addIssue({
        code: "custom",
        path: ["parentId"],
        message: "자기 자신을 부모로 둘 수 없습니다.",
      });
  });
export type GraphicUsage = z.infer<typeof graphicUsageSchema>;
export function parseGraphicUsage(value: unknown): GraphicUsage {
  return graphicUsageSchema.parse(value);
}

/** A section divides a cuesheet with an optional heading and has no output of its own,
 *  so it names no publication and carries no data. Its scope is positional — every
 *  item until the next section — which is why it never nests. */
export const cuesheetSectionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal("section"),
  workspaceId: id,
  cuesheetId: id,
  id,
  revision,
  title: z.string().min(1).max(160),
  parentId: z.null(),
});
export type CuesheetSection = z.infer<typeof cuesheetSectionSchema>;
/** A cuesheet holds graphics and the sections that divide them in one ordered list.
 *  The section branch is tried first: only it carries `kind`. */
export const cuesheetItemSchema = z.union([
  cuesheetSectionSchema,
  graphicUsageSchema,
  htmlCuesheetUsageSchema,
]);
export type CuesheetItem = z.infer<typeof cuesheetItemSchema>;
export function parseCuesheetItem(value: unknown): CuesheetItem {
  return cuesheetItemSchema.parse(value);
}
export function isCuesheetSection(item: CuesheetItem): item is CuesheetSection {
  return "kind" in item && item.kind === "section";
}
export function isCuesheetGraphic(item: CuesheetItem): item is GraphicUsage {
  return !("kind" in item);
}
export function isCuesheetHtml(item: CuesheetItem): item is HtmlCuesheetUsage {
  return "kind" in item && item.kind === "html";
}
export function isCuesheetOutput(
  item: CuesheetItem,
): item is GraphicUsage | HtmlCuesheetUsage {
  return !isCuesheetSection(item);
}

/** Missing required values can be saved; unknown IDs/wrong types can never be silently dropped. */
export function validateGraphicUsage(
  publicationValue: unknown,
  usageValue: unknown,
) {
  const publication = parseGraphicPublication(publicationValue);
  const usage = parseGraphicUsage(usageValue);
  if (publication.workspaceId !== usage.workspaceId)
    throw new Error("workspace_mismatch");
  const { definitionRef } = usage.instance;
  if (
    definitionRef.id !== publication.definition.id ||
    definitionRef.revision !== publication.definition.revision
  )
    throw new Error("definition_reference_mismatch");
  resolveGraphicInstanceDocument(
    publication.definition,
    usage.instance,
    usage.data.values,
  );
  if (
    usage.motionStep !== undefined &&
    !publication.definition.editorSource?.document.motion?.steps.some(
      (step) => step.id === usage.motionStep,
    )
  )
    throw new Error("native_motion_step_unknown");
  const fields = new Map(
    publication.definition.base.fields.map((field) => [field.id, field]),
  );
  for (const [fieldId, value] of Object.entries(usage.data.values)) {
    const field = fields.get(fieldId);
    if (!field) throw new Error(`field_unknown: ${fieldId}`);
    if ((typeof value === "string") !== (field.type === "string"))
      throw new Error(`field_type_mismatch: ${fieldId}`);
  }
  return { publication, usage };
}
