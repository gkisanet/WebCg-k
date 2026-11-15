import { z } from "zod";
import { type HtmlNumberLimits, htmlNumberIssue } from "./html-inputs";
import {
  applyTimerGroup,
  htmlTimerGroupSchema,
  validTimerGroup,
} from "./html-timer-group";

const scalar = z.union([
  z.string().max(10000),
  z.number().finite(),
  z.boolean(),
]);
const identity = {
  id: z.string().min(1).max(160),
  label: z.string().min(1).max(160),
};
const fieldId = z.string().min(1).max(160);
const effect = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("set"), fieldId, value: scalar }),
  z.strictObject({
    op: z.literal("increment"),
    fieldId,
    amount: z.number().finite(),
    min: z.number().finite(),
    max: z.number().finite(),
  }),
]);
export const htmlControlsSchema = z
  .array(
    z.discriminatedUnion("kind", [
      htmlTimerGroupSchema,
      z.strictObject({
        ...identity,
        kind: z.literal("timer"),
        operation: z.enum(["start", "pause", "reset", "toggle"]),
        runningFieldId: fieldId,
        elapsedFieldId: fieldId,
        startedAtFieldId: fieldId,
      }),
      z.strictObject({ ...identity, kind: z.literal("toggle"), fieldId }),
      z.strictObject({ ...identity, kind: z.literal("choice"), fieldId }),
      z.strictObject({
        ...identity,
        kind: z.literal("action"),
        effects: z.array(effect).min(1).max(16),
      }),
    ]),
  )
  .max(48);
export type HtmlControl = z.infer<typeof htmlControlsSchema>[number];
type Field = {
  id: string;
  key: string;
  type: string;
  options?: string[];
  limits?: HtmlNumberLimits;
};
type Scalar = string | number | boolean;
function accepts(f: Field, value: unknown) {
  return f.type === "boolean"
    ? typeof value === "boolean"
    : f.type === "number"
      ? !htmlNumberIssue(value, f.limits)
      : f.type !== "image" &&
        typeof value === "string" &&
        value.length <= 10000 &&
        (f.type !== "select" || !!f.options?.includes(value)) &&
        (f.type !== "color" || /^#[0-9a-f]{6}$/i.test(value));
}
/** The same closed contract is checked at authoring, AI and API boundaries. */
export function validHtmlControls(controls: unknown, fields: Field[]): boolean {
  if (controls === undefined) return true;
  const parsed = htmlControlsSchema.safeParse(controls);
  if (!parsed.success) return false;
  const items = parsed.data;
  if (new Set(items.map((c) => c.id)).size !== items.length) return false;
  return items.every((c) => {
    if (c.kind === "timer-group") {
      const a = c.adjustment;
      const field = fields.find((f) => f.id === a?.fieldId);
      return (
        validTimerGroup(c, fields) &&
        (!a ||
          (!htmlNumberIssue(a.min, field?.limits) &&
            !htmlNumberIssue(a.max, field?.limits)))
      );
    }
    if (c.kind === "timer")
      return (
        new Set([c.runningFieldId, c.elapsedFieldId, c.startedAtFieldId])
          .size === 3 &&
        fields.find((f) => f.id === c.runningFieldId)?.type === "boolean" &&
        [c.elapsedFieldId, c.startedAtFieldId].every(
          (id) => fields.find((f) => f.id === id)?.type === "number",
        )
      );
    if (c.kind !== "action") {
      const f = fields.find((f) => f.id === c.fieldId);
      return c.kind === "toggle"
        ? f?.type === "boolean"
        : f?.type === "select" &&
            !!f.options?.length &&
            f.options.length <= 12 &&
            new Set(f.options).size === f.options.length;
    }
    return (
      new Set(c.effects.map((e) => e.fieldId)).size === c.effects.length &&
      c.effects.every((e) => {
        const f = fields.find((f) => f.id === e.fieldId);
        return (
          !!f &&
          (e.op === "set"
            ? accepts(f, e.value)
            : f.type === "number" &&
              e.min <= e.max &&
              e.amount !== 0 &&
              !htmlNumberIssue(e.min, f.limits) &&
              !htmlNumberIssue(e.max, f.limits))
        );
      })
    );
  });
}
/** Returns one atomic patch keyed by stable field IDs; never evaluates source. */
export function applyHtmlControl(
  control: HtmlControl,
  fields: Field[],
  values: Record<string, unknown>,
  choice?: string,
  nowMs = Date.now(),
): Record<string, Scalar> {
  if (!validHtmlControls([control], fields))
    throw new Error("조작 구조를 확인하세요.");
  const read = (id: string) => {
    const field = fields.find((f) => f.id === id);
    if (!field) throw new Error("연결된 입력을 찾을 수 없습니다.");
    return values[field.key];
  };
  if (control.kind === "timer-group")
    return applyTimerGroup(control, read, choice, nowMs);
  if (control.kind === "timer") {
    const running = read(control.runningFieldId),
      elapsed = read(control.elapsedFieldId),
      started = read(control.startedAtFieldId);
    if (
      typeof running !== "boolean" ||
      typeof elapsed !== "number" ||
      !Number.isFinite(elapsed) ||
      elapsed < 0 ||
      typeof started !== "number" ||
      !Number.isFinite(started) ||
      started < 0 ||
      !Number.isFinite(nowMs) ||
      nowMs < 0
    )
      throw Error("타이머 상태를 확인하세요.");
    const used = elapsed + (running ? Math.max(0, nowMs - started) : 0);
    const nextRunning =
      control.operation === "start" ||
      (control.operation === "toggle" && !running);
    return {
      [control.runningFieldId]: nextRunning,
      [control.elapsedFieldId]: control.operation === "reset" ? 0 : used,
      [control.startedAtFieldId]: nextRunning ? nowMs : 0,
    };
  }
  if (control.kind === "toggle") {
    const value = read(control.fieldId);
    if (typeof value !== "boolean")
      throw new Error("토글 입력값을 확인하세요.");
    return { [control.fieldId]: !value };
  }
  if (control.kind === "choice") {
    const f = fields.find((f) => f.id === control.fieldId);
    if (!f || typeof choice !== "string" || !accepts(f, choice))
      throw new Error("선택값을 확인하세요.");
    return { [control.fieldId]: choice };
  }
  return Object.fromEntries(
    control.effects.map((e) => {
      if (e.op === "set") return [e.fieldId, e.value];
      const before = read(e.fieldId);
      if (typeof before !== "number" || !Number.isFinite(before))
        throw new Error("숫자 입력값을 확인하세요.");
      const next = before + e.amount;
      if (!Number.isFinite(next)) throw new Error("숫자 범위를 초과했습니다.");
      return [e.fieldId, Math.max(e.min, Math.min(e.max, next))];
    }),
  );
}

export const htmlControlsJsonSchema = z.toJSONSchema(htmlControlsSchema);
