import type {
  GraphicDocument,
  GraphicField,
  GraphicInputs,
} from "./graphic-document";
import { nodeIsLocked } from "./graphic-groups";

export const MAX_GRAPHIC_FIELDS = 20;

function details(
  doc: GraphicDocument,
  value: Pick<GraphicField, "id" | "label">,
  previousId?: string,
) {
  const id = value.id.trim();
  const label = value.label.trim();
  if (!label || [...label].length > 160)
    throw Error("입력 이름은 1~160자로 입력하세요.");
  if (!id || [...id].length > 160)
    throw Error("입력 ID는 1~160자로 입력하세요.");
  if (doc.fields?.some((f) => f.id === id && f.id !== previousId))
    throw Error("이미 사용 중인 입력 ID입니다.");
  return { id, label };
}

export function graphicFieldLocked(doc: GraphicDocument, id: string) {
  return doc.elements.some(
    (node) => node.fieldId === id && nodeIsLocked(doc, node),
  );
}

export function addGraphicField(
  doc: GraphicDocument,
  nodeId: string,
  value: Pick<GraphicField, "id" | "label">,
): GraphicDocument {
  const node = doc.elements.find((node) => node.id === nodeId);
  if (!node || node.type === "rect" || nodeIsLocked(doc, node))
    throw Error("편집할 텍스트나 이미지를 선택하세요.");
  if ((doc.fields?.length ?? 0) >= MAX_GRAPHIC_FIELDS)
    throw Error(`입력은 최대 ${MAX_GRAPHIC_FIELDS}개까지 만들 수 있습니다.`);
  const field = { ...details(doc, value), type: node.type };
  return {
    ...doc,
    fields: [...(doc.fields ?? []), field],
    elements: doc.elements.map((n) =>
      n.id === nodeId
        ? { ...n, fieldId: field.id, contentDefault: undefined }
        : n,
    ),
  };
}

export function updateGraphicField(
  doc: GraphicDocument,
  previousId: string,
  value: Pick<GraphicField, "id" | "label">,
): GraphicDocument {
  if (!doc.fields?.some((f) => f.id === previousId))
    throw Error("수정할 입력이 없습니다.");
  const next = details(doc, value, previousId);
  if (next.id !== previousId && graphicFieldLocked(doc, previousId))
    throw Error("이 입력을 쓰는 잠긴 요소를 해제한 뒤 ID를 변경하세요.");
  return {
    ...doc,
    fields: doc.fields.map((f) =>
      f.id === previousId ? { ...f, ...next } : f,
    ),
    elements: doc.elements.map((n) =>
      n.fieldId === previousId ? { ...n, fieldId: next.id } : n,
    ),
  };
}

export function deleteGraphicField(
  doc: GraphicDocument,
  id: string,
): GraphicDocument {
  if (!doc.fields?.some((f) => f.id === id))
    throw Error("삭제할 입력이 없습니다.");
  if (graphicFieldLocked(doc, id))
    throw Error("이 입력을 쓰는 잠긴 요소를 해제한 뒤 삭제하세요.");
  return {
    ...doc,
    fields: doc.fields.filter((f) => f.id !== id),
    elements: doc.elements.map((node) => {
      if (node.fieldId !== id) return node;
      const { fieldId: _field, contentDefault: _default, ...fixed } = node;
      return { ...fixed, exposed: [] };
    }),
  };
}

type FieldDocument = {
  fields?: readonly { id: string; type: string }[];
  elements: readonly { id: string; fieldId?: string }[];
};

/** A renamed field keeps all its element references; rebinding to another
 * existing field must never inherit that field's values or form metadata. */
export function previousGraphicFieldId(
  before: FieldDocument,
  after: FieldDocument,
  id: string,
) {
  if (before.fields?.some((f) => f.id === id)) return id;
  const nodes = after.elements.filter((n) => n.fieldId === id);
  const previousIds = new Set(
    nodes.flatMap((node) => {
      const old = before.elements.find((n) => n.id === node.id)?.fieldId;
      return old ? [old] : [];
    }),
  );
  if (previousIds.size !== 1) return undefined;
  const previous = [...previousIds][0];
  const field = before.fields?.find((f) => f.id === previous);
  if (
    !field ||
    after.fields?.some((f) => f.id === previous) ||
    after.fields?.find((f) => f.id === id)?.type !== field.type ||
    before.elements.some(
      (n) => n.fieldId === previous && !nodes.some((next) => next.id === n.id),
    )
  )
    return undefined;
  return previous;
}

export function reconcileGraphicFieldInputs(
  before: GraphicDocument,
  after: GraphicDocument,
  values: GraphicInputs,
): GraphicInputs {
  const next = Object.fromEntries(
    (after.fields ?? []).flatMap((field) => {
      const previous = previousGraphicFieldId(before, after, field.id);
      const value = previous ? values[previous] : undefined;
      return previous && Object.hasOwn(values, previous) && value !== undefined
        ? [[field.id, value]]
        : [];
    }),
  );
  return Object.keys(next).length === Object.keys(values).length &&
    Object.entries(next).every(([id, value]) => values[id] === value)
    ? values
    : next;
}
