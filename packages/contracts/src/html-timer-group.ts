import { z } from "zod";

const ref = z.string().min(1).max(160);
export const htmlTimerGroupSchema = z.strictObject({
  id: ref,
  label: ref,
  kind: z.literal("timer-group"),
  operation: z.enum(["select", "toggle", "reset", "adjust"]),
  selectionFieldId: ref,
  runningFieldId: ref,
  startedAtFieldId: ref,
  channels: z
    .array(
      z.strictObject({ value: ref, elapsedFieldId: ref, durationFieldId: ref }),
    )
    .min(2)
    .max(12),
  adjustment: z
    .strictObject({
      fieldId: ref,
      amount: z.number().finite(),
      min: z.number().finite().nonnegative(),
      max: z.number().finite().nonnegative(),
    })
    .nullable(),
});
export type HtmlTimerGroup = z.infer<typeof htmlTimerGroupSchema>;
export function timerGroupFields(c: HtmlTimerGroup) {
  return [
    c.selectionFieldId,
    c.runningFieldId,
    c.startedAtFieldId,
    ...c.channels.flatMap((ch) => [ch.elapsedFieldId, ch.durationFieldId]),
  ];
}
export function validTimerGroup(
  c: HtmlTimerGroup,
  fields: { id: string; type: string; options?: string[] }[],
) {
  const refs = timerGroupFields(c),
    selection = fields.find((f) => f.id === c.selectionFieldId);
  return (
    new Set(refs).size === refs.length &&
    selection?.type === "select" &&
    selection.options?.length === c.channels.length &&
    new Set(c.channels.map((ch) => ch.value)).size === c.channels.length &&
    c.channels.every((ch) => selection.options?.includes(ch.value)) &&
    fields.find((f) => f.id === c.runningFieldId)?.type === "boolean" &&
    [
      c.startedAtFieldId,
      ...c.channels.flatMap((ch) => [ch.elapsedFieldId, ch.durationFieldId]),
    ].every((id) => fields.find((f) => f.id === id)?.type === "number") &&
    (c.operation === "adjust"
      ? !!c.adjustment &&
        c.adjustment.amount !== 0 &&
        c.adjustment.min <= c.adjustment.max &&
        c.channels.some((ch) => ch.durationFieldId === c.adjustment?.fieldId)
      : c.adjustment === null)
  );
}
/** Snapshot the old speaker before switching/budget changes, in one server-time patch. */
export function applyTimerGroup(
  c: HtmlTimerGroup,
  read: (id: string) => unknown,
  choice: string | undefined,
  now: number,
): Record<string, string | number | boolean> {
  const numeric = (id: string) => {
    const v = read(id);
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0)
      throw Error("타이머 상태를 확인하세요.");
    return v;
  };
  const selected = read(c.selectionFieldId),
    running = read(c.runningFieldId),
    started = numeric(c.startedAtFieldId);
  const active = c.channels.find((ch) => ch.value === selected);
  if (
    !active ||
    typeof running !== "boolean" ||
    !Number.isFinite(now) ||
    now < 0
  )
    throw Error("타이머 상태를 확인하세요.");
  for (const ch of c.channels) {
    numeric(ch.elapsedFieldId);
    if (!Number.isFinite(numeric(ch.durationFieldId) * 1000))
      throw Error("타이머 범위를 확인하세요.");
  }
  const cap = numeric(active.durationFieldId) * 1000;
  const used = Math.min(
    cap,
    numeric(active.elapsedFieldId) + (running ? Math.max(0, now - started) : 0),
  );
  if (!Number.isFinite(used) || !Number.isFinite(cap))
    throw Error("타이머 범위를 확인하세요.");
  const patch: Record<string, string | number | boolean> = {
    [active.elapsedFieldId]: used,
  };
  let target = active,
    nextRunning = running && used < cap;
  if (c.operation === "select") {
    const channel = c.channels.find((ch) => ch.value === choice);
    if (!channel) throw Error("선택값을 확인하세요.");
    target = channel;
    patch[c.selectionFieldId] = channel.value;
    nextRunning = running;
  } else if (c.operation === "toggle") nextRunning = !nextRunning;
  else if (c.operation === "reset") {
    for (const ch of c.channels) patch[ch.elapsedFieldId] = 0;
    nextRunning = false;
  } else if (c.adjustment) {
    const a = c.adjustment;
    const next = numeric(a.fieldId) + a.amount;
    if (!Number.isFinite(next)) throw Error("숫자 범위를 초과했습니다.");
    patch[a.fieldId] = Math.max(a.min, Math.min(a.max, next));
  }
  const targetUsed = Number(
    patch[target.elapsedFieldId] ?? read(target.elapsedFieldId),
  );
  const targetCap =
    Number(patch[target.durationFieldId] ?? read(target.durationFieldId)) *
    1000;
  nextRunning = nextRunning && targetUsed < targetCap;
  patch[c.runningFieldId] = nextRunning;
  patch[c.startedAtFieldId] = nextRunning ? now : 0;
  return patch;
}
