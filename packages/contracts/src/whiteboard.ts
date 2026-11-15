import { z } from "zod";

export const inkPointSchema = z.strictObject({
  x: z.number().finite().min(0).max(3840),
  y: z.number().finite().min(0).max(2160),
  pressure: z.number().min(0).max(1),
});
export const inkStrokeSchema = z.strictObject({
  id: z.uuid(),
  tool: z.enum(["pen", "highlighter", "eraser"]),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  width: z.number().finite().min(1).max(192),
  points: z.array(inkPointSchema).min(1).max(4000),
});
export const whiteboardContentSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(120),
    width: z.union([z.literal(1920), z.literal(3840)]),
    height: z.union([z.literal(1080), z.literal(2160)]),
    strokes: z.array(inkStrokeSchema).max(500),
  })
  .superRefine((doc, ctx) => {
    if (doc.width / doc.height !== 16 / 9)
      ctx.addIssue({ code: "custom", message: "Invalid resolution" });
    const ids = new Set<string>();
    let points = 0;
    for (const stroke of doc.strokes) {
      if (ids.has(stroke.id))
        ctx.addIssue({ code: "custom", message: "Duplicate stroke" });
      ids.add(stroke.id);
      points += stroke.points.length;
      if (stroke.points.some((p) => p.x > doc.width || p.y > doc.height))
        ctx.addIssue({ code: "custom", message: "Point outside board" });
    }
    if (points > 20000)
      ctx.addIssue({ code: "custom", message: "Point budget exceeded" });
  });
export const whiteboardSchema = z.strictObject({
  id: z.uuid(),
  workspaceId: z.string().min(1),
  revision: z.number().int().positive(),
  content: whiteboardContentSchema,
});
export const whiteboardWriteSchema = z.strictObject({
  expectedRevision: z.number().int().min(0),
  content: whiteboardContentSchema,
});
export type WhiteboardContent = z.infer<typeof whiteboardContentSchema>;
export type Whiteboard = z.infer<typeof whiteboardSchema>;
export type InkStroke = z.infer<typeof inkStrokeSchema>;
export const whiteboardPageSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id: z.uuid(),
        name: z.string(),
        revision: z.number().int().positive(),
      }),
    )
    .max(50),
  nextCursor: z.uuid().nullable(),
});

export const whiteboardOutputSchema = z.strictObject({
  executionId: z.uuid(),
  boardId: z.uuid(),
  revision: z.number().int().positive(),
  content: whiteboardContentSchema,
});
export const whiteboardOutputOperationSchema = z.discriminatedUnion(
  "operation",
  [
    z.strictObject({
      operation: z.literal("on"),
      boardId: z.uuid(),
      content: whiteboardContentSchema,
    }),
    z.strictObject({ operation: z.literal("off"), executionId: z.uuid() }),
    z.strictObject({
      operation: z.literal("edit"),
      executionId: z.uuid(),
      expectedRevision: z.number().int().positive(),
      keep: z.number().int().min(0).max(500),
      strokes: z.array(inkStrokeSchema).max(500),
    }),
  ],
);
export type WhiteboardOutput = z.infer<typeof whiteboardOutputSchema>;
export function editWhiteboardOutput(
  current: WhiteboardOutput | undefined,
  operation: z.infer<typeof whiteboardOutputOperationSchema>,
  executionId: string,
): WhiteboardOutput | undefined {
  if (operation.operation === "on")
    return whiteboardOutputSchema.parse({
      executionId,
      boardId: operation.boardId,
      revision: 1,
      content: operation.content,
    });
  if (!current || current.executionId !== operation.executionId)
    throw Error("whiteboard_target_changed");
  if (operation.operation === "off") return undefined;
  if (
    current.revision !== operation.expectedRevision ||
    operation.keep > current.content.strokes.length
  )
    throw Error("whiteboard_revision_changed");
  return whiteboardOutputSchema.parse({
    ...current,
    revision: current.revision + 1,
    content: {
      ...current.content,
      strokes: [
        ...current.content.strokes.slice(0, operation.keep),
        ...operation.strokes,
      ],
    },
  });
}

export const whiteboardLiveWriteSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("claim"),
    editorId: z.uuid(),
    generation: z.uuid(),
    expectedRevision: z.number().int().positive(),
    replaceGeneration: z.uuid().optional(),
    content: whiteboardContentSchema,
  }),
  z.strictObject({
    kind: z.literal("update"),
    editorId: z.uuid(),
    generation: z.uuid(),
    sequence: z.number().int().positive(),
    patch: z
      .strictObject({
        keep: z.number().int().min(0).max(500),
        strokes: z.array(inkStrokeSchema).max(500),
        name: z.string().trim().min(1).max(120),
      })
      .optional(),
  }),
  z.strictObject({
    kind: z.literal("release"),
    editorId: z.uuid(),
    generation: z.uuid(),
  }),
]);
export const whiteboardLiveSchema = z.strictObject({
  id: z.uuid(),
  workspaceId: z.string().min(1),
  version: z.string().min(1).max(180),
  storedRevision: z.number().int().positive(),
  active: z.boolean(),
  writer: z
    .strictObject({ actorId: z.string(), editorId: z.uuid() })
    .nullable(),
  generation: z.uuid().nullable(),
  sequence: z.number().int().min(0),
  expiresAtMs: z.number().finite().nonnegative(),
  content: whiteboardContentSchema.optional(),
});
export type WhiteboardLive = z.infer<typeof whiteboardLiveSchema>;
