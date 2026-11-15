import { z } from "zod";
import { isHtmlImageValue } from "./html-assets";

export const htmlNumberLimitsSchema = z
  .strictObject({
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    integer: z.boolean().optional(),
  })
  .refine(
    (v) => v.min === undefined || v.max === undefined || v.min <= v.max,
    "최솟값은 최댓값보다 클 수 없습니다.",
  );
export type HtmlNumberLimits = z.infer<typeof htmlNumberLimitsSchema>;
const key = z
  .string()
  .regex(/^[a-zA-Z]\w*$/)
  .max(160);
export const htmlTableColumnSchema = z.strictObject({
  key,
  label: z.string().min(1).max(160),
  type: z.enum(["text", "number", "select", "color"]),
  options: z.array(z.string().max(4000)).min(1).max(200).optional(),
  limits: htmlNumberLimitsSchema.optional(),
  required: z.boolean().optional(),
});
export const htmlTableSchema = z
  .strictObject({
    columns: z.array(htmlTableColumnSchema).min(1).max(16),
    minRows: z.number().int().min(0).max(200),
    maxRows: z.number().int().min(1).max(200),
    filterColumn: key.optional(),
    maxRowsPerGroup: z
      .strictObject({ column: key, max: z.number().int().min(1).max(200) })
      .optional(),
    sums: z
      .array(
        z.strictObject({
          column: key,
          groupBy: key.optional(),
          max: z.number().finite(),
        }),
      )
      .max(16)
      .optional(),
  })
  .superRefine((table, ctx) => {
    const columns = table.columns;
    if (
      table.minRows > table.maxRows ||
      new Set(columns.map((c) => c.key)).size !== columns.length ||
      columns.some(
        (c) =>
          (c.limits && c.type !== "number") ||
          (c.type === "select" && !c.options?.length),
      ) ||
      (table.maxRowsPerGroup &&
        !columns.some((c) => c.key === table.maxRowsPerGroup?.column)) ||
      (table.filterColumn &&
        !columns.some((c) => c.key === table.filterColumn)) ||
      table.sums?.some(
        (s) =>
          !columns.some((c) => c.key === s.column && c.type === "number") ||
          (s.groupBy && !columns.some((c) => c.key === s.groupBy)),
      )
    )
      ctx.addIssue({
        code: "custom",
        message: "표의 열·행 수·합계 조건을 확인하세요.",
      });
  });
export type HtmlTable = z.infer<typeof htmlTableSchema>;
export type HtmlTableRow = Record<string, string | number>;
export const htmlFieldSchema = z
  .strictObject({
    id: z.string().min(1).max(160),
    key,
    label: z.string().max(160),
    type: z.enum([
      "text",
      "multiline",
      "image",
      "number",
      "boolean",
      "select",
      "color",
    ]),
    options: z.array(z.string().max(4000)).max(200).optional(),
    limits: htmlNumberLimitsSchema.optional(),
    // Tables remain JSON text in scalar inputs, preserving pinned legacy documents.
    table: htmlTableSchema.optional(),
    optionsFrom: z
      .strictObject({ fieldId: z.string().min(1).max(160), column: key })
      .optional(),
  })
  .refine(
    (f) =>
      (!f.limits || f.type === "number") &&
      (!f.table || f.type === "multiline") &&
      (!f.optionsFrom || f.type === "text"),
    "숫자 조건은 숫자 입력, 표는 여러 줄 입력에 연결하세요.",
  );
export type HtmlInputField = z.infer<typeof htmlFieldSchema>;
export const htmlInputRulesSchema = z
  .array(
    z.strictObject({
      label: z.string().min(1).max(160),
      fieldIds: z.array(z.string().min(1).max(160)).min(2).max(200),
      max: z.number().finite(),
    }),
  )
  .max(32);
export type HtmlInputRule = z.infer<typeof htmlInputRulesSchema>[number];

export function htmlNumberIssue(
  value: unknown,
  limits?: HtmlNumberLimits,
): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value))
    return "유효한 숫자를 입력하세요.";
  if (limits?.integer && !Number.isSafeInteger(value))
    return "안전한 범위의 정수를 입력하세요.";
  if (limits?.min !== undefined && value < limits.min)
    return `${limits.min} 이상을 입력하세요.`;
  if (limits?.max !== undefined && value > limits.max)
    return `${limits.max} 이하를 입력하세요.`;
}

function cellIssue(column: HtmlTable["columns"][number], value: unknown) {
  if (column.type === "number") return htmlNumberIssue(value, column.limits);
  if (typeof value !== "string" || value.length > 4000)
    return "4000자 이내의 문자를 입력하세요.";
  if (column.required && !value.trim()) return "값을 입력하세요.";
  if (column.type === "select" && !column.options?.includes(value))
    return "목록의 값을 선택하세요.";
  if (column.type === "color" && !/^#[0-9a-f]{6}$/i.test(value))
    return "색상 값을 확인하세요.";
}

/** Throws with the exact row/column; never truncates, rounds or repairs input. */
export function parseHtmlTable(
  table: HtmlTable,
  value: unknown,
): HtmlTableRow[] {
  if (typeof value !== "string" || value.length > 1_000_000)
    throw new Error("표 입력 크기를 확인하세요.");
  let rows: unknown;
  try {
    rows = JSON.parse(value);
  } catch {
    throw new Error("표 입력 형식을 확인하세요.");
  }
  if (
    !Array.isArray(rows) ||
    rows.length < table.minRows ||
    rows.length > table.maxRows
  )
    throw new Error(`표는 ${table.minRows}~${table.maxRows}행이어야 합니다.`);
  rows.forEach((row, index) => {
    if (
      !row ||
      typeof row !== "object" ||
      Array.isArray(row) ||
      Object.keys(row).some((k) => !table.columns.some((c) => c.key === k))
    )
      throw new Error(`${index + 1}행: 열 구성을 확인하세요.`);
    for (const column of table.columns) {
      const issue = cellIssue(
        column,
        Object.hasOwn(row, column.key) ? row[column.key] : undefined,
      );
      if (issue) throw new Error(`${index + 1}행 · ${column.label}: ${issue}`);
    }
  });
  const typed = rows as HtmlTableRow[];
  if (table.maxRowsPerGroup) {
    const rule = table.maxRowsPerGroup,
      counts = new Map<string, number>();
    for (const row of typed) {
      const group = String(row[rule.column]),
        count = (counts.get(group) ?? 0) + 1;
      if (count > rule.max)
        throw new Error(`${group}: 최대 ${rule.max}행까지 표시할 수 있습니다.`);
      counts.set(group, count);
    }
  }
  for (const rule of table.sums ?? []) {
    const totals = new Map<string, number>();
    for (const row of typed) {
      const group = rule.groupBy ? String(row[rule.groupBy]) : "전체";
      totals.set(group, (totals.get(group) ?? 0) + Number(row[rule.column]));
    }
    for (const [group, total] of totals)
      if (total > rule.max + 1e-9)
        throw new Error(
          `${group} · ${table.columns.find((c) => c.key === rule.column)?.label}: 합계는 ${rule.max} 이하여야 합니다.`,
        );
  }
  return typed;
}

/** Clipboard TSV, including Excel quoted tabs/newlines and CRLF. No implicit header removal. */
export function htmlTableFromClipboard(
  table: HtmlTable,
  source: string,
): HtmlTableRow[] {
  if (source.length > 1_000_000) throw new Error("붙여넣기 크기를 확인하세요.");
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '"' && (!cell || quoted)) {
      if (quoted && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (c === "\t" || c === "\n" || c === "\r")) {
      row.push(cell);
      cell = "";
      if (c !== "\t") {
        rows.push(row);
        row = [];
        if (c === "\r" && source[i + 1] === "\n") i++;
      }
    } else cell += c;
  }
  if (quoted) throw new Error("붙여넣기의 따옴표를 확인하세요.");
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const result = rows.map((cells, i) => {
    if (cells.length !== table.columns.length)
      throw new Error(
        `${i + 1}행: ${table.columns.length}개 열을 붙여넣으세요. 머리글은 제외하세요.`,
      );
    return Object.fromEntries(
      table.columns.map((c, j) => {
        const text = cells[j] ?? "";
        return [
          c.key,
          c.type === "number" && text.trim() ? Number(text) : text,
        ];
      }),
    );
  });
  return parseHtmlTable(table, JSON.stringify(result));
}

export function htmlFieldIssue(
  field: Pick<HtmlInputField, "type" | "options" | "limits" | "table">,
  value: unknown,
): string | undefined {
  if (field.table) {
    try {
      parseHtmlTable(field.table, value);
    } catch (e) {
      return (e as Error).message;
    }
    return;
  }
  if (field.type === "number") return htmlNumberIssue(value, field.limits);
  if (field.type === "boolean")
    return typeof value === "boolean"
      ? undefined
      : "켜짐·꺼짐 값을 확인하세요.";
  if (field.type === "image" && isHtmlImageValue(value)) return;
  if (typeof value !== "string") return "문자 입력을 확인하세요.";
  if (field.type === "select" && !field.options?.includes(value))
    return "목록의 값을 선택하세요.";
  if (field.type === "color" && !/^#[0-9a-f]{6}$/i.test(value))
    return "색상 값을 확인하세요.";
}

export function htmlInputIssues(
  doc: { fields: HtmlInputField[]; inputRules?: HtmlInputRule[] },
  values: Record<string, unknown>,
): string[] {
  const issues: string[] = [];
  for (const f of doc.fields) {
    const issue = htmlFieldIssue(f, values[f.key]);
    if (issue) issues.push(`${f.label}: ${issue}`);
  }
  for (const f of doc.fields.filter((f) => f.optionsFrom)) {
    const source = doc.fields.find((s) => s.id === f.optionsFrom?.fieldId);
    const column = f.optionsFrom?.column ?? "";
    if (!source?.table?.columns.some((c) => c.key === column)) {
      issues.push(`${f.label}: 선택 목록 연결을 확인하세요.`);
      continue;
    }
    try {
      if (
        !parseHtmlTable(source.table, values[source.key]).some(
          (r) => r[column] === values[f.key],
        )
      )
        issues.push(`${f.label}: 표에 있는 값을 선택하세요.`);
    } catch {
      /* Source field already reports its table error. */
    }
  }
  for (const rule of doc.inputRules ?? []) {
    const fields = rule.fieldIds.map((id) =>
      doc.fields.find((f) => f.id === id),
    );
    if (
      new Set(rule.fieldIds).size !== rule.fieldIds.length ||
      fields.some((f) => f?.type !== "number")
    ) {
      issues.push(`${rule.label}: 합계 조건의 연결을 확인하세요.`);
      continue;
    }
    const total = fields.reduce(
      (sum, f) => sum + Number(values[f?.key ?? ""]),
      0,
    );
    if (total > rule.max + 1e-9)
      issues.push(`${rule.label}: 합계는 ${rule.max} 이하여야 합니다.`);
  }
  return issues;
}
