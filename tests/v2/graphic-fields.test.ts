import { compileStaticEditor } from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { projectStaticEditorDraft } from "../../apps/studio/src/connected/graphic-editor/static-editor-save";
import {
  createGraphicDocument,
  type GraphicDocument,
} from "../../apps/studio/src/features/graphic-editor/graphic-document";
import {
  addGraphicField,
  deleteGraphicField,
  MAX_GRAPHIC_FIELDS,
  reconcileGraphicFieldInputs,
  updateGraphicField,
} from "../../apps/studio/src/features/graphic-editor/graphic-fields";
import { resolveGraphic } from "../../apps/studio/src/features/graphic-editor/graphic-input";
import { staticEditorFixture } from "./fixtures/static-editor";

function fixture() {
  const doc = createGraphicDocument("person");
  const text = doc.elements.find((n) => n.type === "text" && n.fieldId);
  if (!text?.fieldId) throw Error("missing connected text");
  const field = doc.fields?.find((f) => f.id === text.fieldId);
  if (!field) throw Error("missing field");
  return { doc, text, field };
}

describe("graphic cue field management", () => {
  it("adds a typed field and connects only the selected element, preserving the old field", () => {
    const { doc, text, field } = fixture();
    const before = structuredClone(doc);
    const added = addGraphicField(doc, text.id, {
      id: " speaker ",
      label: " 출연자 ",
    });
    expect(added.fields).toContainEqual({
      id: "speaker",
      label: "출연자",
      type: "text",
    });
    expect(added.fields).toContainEqual(field);
    expect(added.elements.find((n) => n.id === text.id)?.fieldId).toBe(
      "speaker",
    );
    expect(doc).toEqual(before);
    const image = doc.elements.find((n) => n.type === "image");
    if (!image) throw Error("missing image");
    expect(
      addGraphicField(doc, image.id, { id: "photo", label: "사진" }).fields?.at(
        -1,
      )?.type,
    ).toBe("image");
  });

  it("renames shared IDs atomically while preserving defaults, element identities and source content", () => {
    const { doc, text, field } = fixture();
    field.default = "입력 기본값";
    field.required = false;
    const copy = { ...text, id: "copy", text: "다른 원본 문구" };
    doc.elements.push(copy);
    const before = structuredClone(doc);
    const updated = updateGraphicField(doc, field.id, {
      id: "speaker",
      label: "출연자",
    });
    expect(updated.fields?.find((f) => f.id === "speaker")).toEqual({
      ...field,
      id: "speaker",
      label: "출연자",
    });
    expect(
      updated.elements
        .filter((n) => [text.id, copy.id].includes(n.id))
        .map((n) => n.fieldId),
    ).toEqual(["speaker", "speaker"]);
    const output = resolveGraphic(updated, { speaker: "방송 입력" });
    expect(
      output.elements.filter((n) => n.fieldId === "speaker").map((n) => n.text),
    ).toEqual(["방송 입력", "방송 입력"]);
    expect(updated.elements.find((n) => n.id === copy.id)?.text).toBe(
      "다른 원본 문구",
    );
    expect(doc).toEqual(before);
  });

  it("moves trial values with an ID rename and its undo without transferring values to newly added fields", () => {
    const { doc, text, field } = fixture();
    const trial = Object.fromEntries([[field.id, "시험 문구"]]);
    const updated = updateGraphicField(doc, field.id, {
      id: "speaker",
      label: field.label,
    });
    const migrated = reconcileGraphicFieldInputs(doc, updated, trial);
    expect(migrated).toEqual({ speaker: "시험 문구" });
    expect(reconcileGraphicFieldInputs(updated, doc, migrated)).toEqual(trial);
    const added = addGraphicField(doc, text.id, {
      id: "speaker",
      label: "새 입력",
    });
    expect(reconcileGraphicFieldInputs(doc, added, trial)).toEqual(trial);
    expect(reconcileGraphicFieldInputs(doc, doc, trial)).toBe(trial);
  });

  it("deletes the field and every binding while keeping artwork, unrelated fields and the source immutable", () => {
    const { doc, text, field } = fixture();
    doc.elements.push({ ...text, id: "copy", contentDefault: "field" });
    const before = structuredClone(doc);
    const removed = deleteGraphicField(doc, field.id);
    expect(removed.fields?.some((f) => f.id === field.id)).toBe(false);
    expect(removed.elements.some((n) => n.fieldId === field.id)).toBe(false);
    expect(
      removed.elements.map((n) => [n.id, n.text, n.source, n.x, n.y]),
    ).toEqual(doc.elements.map((n) => [n.id, n.text, n.source, n.x, n.y]));
    expect(
      removed.elements.find((n) => n.id === "copy")?.contentDefault,
    ).toBeUndefined();
    expect(
      reconcileGraphicFieldInputs(doc, removed, { [field.id]: "시험" }),
    ).toEqual({});
    expect(doc).toEqual(before);
  });

  it("rejects blank, duplicate or oversized IDs across types and enforces the field count", () => {
    const { doc, text, field } = fixture();
    const other = doc.fields?.find((f) => f.id !== field.id);
    if (!other) throw Error("missing other field");
    expect(() =>
      updateGraphicField(doc, field.id, { id: other.id, label: "중복" }),
    ).toThrow("이미 사용 중");
    for (const id of [" ", "x".repeat(161)])
      expect(() =>
        updateGraphicField(doc, field.id, { id, label: "입력" }),
      ).toThrow("입력 ID");
    expect(() =>
      updateGraphicField(doc, field.id, { id: field.id, label: " " }),
    ).toThrow("입력 이름");
    doc.fields = Array.from({ length: MAX_GRAPHIC_FIELDS }, (_, n) => ({
      id: `field-${n}`,
      label: `${n}`,
      type: "text",
    }));
    expect(() =>
      addGraphicField(doc, text.id, { id: "new", label: "새 입력" }),
    ).toThrow("최대 20개");
  });

  it("honors locks on every shared element, including ancestor locks, while allowing a label-only edit", () => {
    const { doc, text, field } = fixture();
    doc.groups.push({ id: "locked-group", name: "잠긴 그룹", locked: true });
    doc.elements.push({ ...text, id: "locked-copy", groupId: "locked-group" });
    expect(() =>
      updateGraphicField(doc, field.id, { id: "renamed", label: field.label }),
    ).toThrow("잠긴 요소");
    expect(() => deleteGraphicField(doc, field.id)).toThrow("잠긴 요소");
    expect(
      updateGraphicField(doc, field.id, {
        id: field.id,
        label: "새 이름",
      }).fields?.find((f) => f.id === field.id)?.label,
    ).toBe("새 이름");
    text.locked = true;
    expect(() =>
      addGraphicField(doc, text.id, { id: "new", label: "입력" }),
    ).toThrow("선택하세요");
  });

  it("keeps prototype-named IDs as own keys without leaking removed or unrelated trial values", () => {
    const { doc, field } = fixture();
    const updated = updateGraphicField(doc, field.id, {
      id: "__proto__",
      label: field.label,
    });
    const trial = reconcileGraphicFieldInputs(doc, updated, {
      [field.id]: "시험",
    });
    expect(Object.hasOwn(trial, "__proto__")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(trial, "__proto__")?.value).toBe(
      "시험",
    );
    expect(
      reconcileGraphicFieldInputs(
        updated,
        deleteGraphicField(updated, "__proto__"),
        trial,
      ),
    ).toEqual({});
  });

  it("saves renamed Scene bindings and form help while leaving the previous publication intact", () => {
    const { draft, source } = staticEditorFixture();
    const before = structuredClone(draft);
    const field = source.document.fields?.find((f) => f.type === "text");
    if (!field) throw Error("missing field");
    draft.form = draft.form.map((f) =>
      f.fieldId === field.id ? { ...f, help: "취재원 확인" } : f,
    );
    const next = structuredClone(source);
    next.document = updateGraphicField(
      next.document as GraphicDocument,
      field.id,
      { id: "speaker", label: "출연자" },
    );
    const saved = projectStaticEditorDraft(
      draft,
      next,
      compileStaticEditor(next, draft.scene),
      "이름 수정",
    );
    expect(saved.scene.fields.some((f) => f.id === field.id)).toBe(false);
    expect(saved.scene.fields.find((f) => f.id === "speaker")?.label).toBe(
      "출연자",
    );
    expect(saved.form.find((f) => f.fieldId === "speaker")?.help).toBe(
      "취재원 확인",
    );
    expect(
      saved.editorSource?.document.elements.filter(
        (n) => n.fieldId === "speaker",
      ).length,
    ).toBeGreaterThan(0);
    expect(draft.scene).toEqual(before.scene);
    expect(draft.editorSource).toEqual(before.editorSource);
    const native = { ...draft, editorSource: undefined };
    expect(
      projectStaticEditorDraft(
        native,
        next,
        compileStaticEditor(next, native.scene),
        "기존 원본 ID 수정",
      ).form.find((f) => f.fieldId === "speaker")?.help,
    ).toBe("취재원 확인");
  });
});
