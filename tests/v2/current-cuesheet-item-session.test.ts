import {
  canonicalJson,
  compileStaticEditor,
  type GraphicPublication,
  type GraphicUsage,
  isCuesheetGraphic,
  prepareGraphicPublication,
  staticEditorNodeLocked,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  applyItemSession,
  changedItemUsages,
  changeItemSession,
  createItemEditorSession,
  type ItemEditorSession,
  travelItemSession,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-item-session";
import {
  editedUsage,
  type TextDraft,
  textSave,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-text";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection } from "../../apps/studio/src/services/usage";
import { staticEditorOverrideFixture } from "./fixtures/static-editor-overrides";

function present<T>(value: T | undefined): T {
  if (value === undefined) throw Error("missing session fixture");
  return value;
}

function fixture(
  sharedId = "headline",
  sharedNamespace: "native" | "editor" = "editor",
) {
  // The definition requires distinct native/editor public IDs. Data IDs may
  // coincide with either namespace, so exercise both valid overlap cases.
  const nativeId = sharedNamespace === "native" ? sharedId : "native-opacity";
  const editorId = sharedNamespace === "editor" ? sharedId : "editor-size";
  const value = staticEditorOverrideFixture();
  if (sharedId !== "headline") {
    for (const field of value.source.document.fields ?? [])
      if (field.id === "headline") field.id = sharedId;
    for (const node of value.source.document.elements)
      if (node.fieldId === "headline") node.fieldId = sharedId;
  }
  value.draft.scene = compileStaticEditor(value.source, value.draft.scene);
  value.draft.editorSource = value.source;
  value.draft.form = value.draft.scene.fields.map((field) => ({
    fieldId: field.id,
    help: "",
    semanticId: null,
  }));
  value.draft.elementMetadata = value.source.document.elements.map((node) => ({
    nodeId: node.id,
    label: node.name,
    locked: staticEditorNodeLocked(value.source.document, node),
  }));
  value.draft.exposedProperties = [
    { id: nativeId, nodeId: "name", property: "opacity" },
    { id: "native-x", nodeId: "name", property: "x" },
  ];
  value.draft.editorExposedProperties = (
    value.draft.editorExposedProperties ?? []
  )
    .filter(
      (property) =>
        !(
          property.nodeId === "name" &&
          ["opacity", "x"].includes(property.property)
        ),
    )
    .map((property) =>
      property.nodeId === "name" && property.property === "fontSize"
        ? { ...property, id: editorId }
        : property,
    );
  const publication = prepareGraphicPublication(value.draft, 1, 1);
  const graphic = (
    id: string,
    parentId: string | null = null,
  ): GraphicUsage => ({
    schemaVersion: 1,
    workspaceId: publication.workspaceId,
    cuesheetId: "session-cue",
    id,
    revision: 3,
    title: id,
    parentId,
    instance: {
      id: `instance-${id}`,
      revision: 5,
      definitionRef: { id: publication.definition.id, revision: 1 },
      variantId: null,
      overrides: {},
      editorOverrides: {},
    },
    data: {
      revision: 4,
      values: Object.fromEntries([
        [sharedId, "서버 이름"],
        ["job", "서버 직함"],
      ]),
    },
  });
  const section = (id: string) =>
    newSection("session-cue", publication.workspaceId, id, id);
  const record: CuesheetRecord = {
    cuesheet: {
      schemaVersion: 1,
      workspaceId: publication.workspaceId,
      id: "session-cue",
      title: "순수 항목 세션",
      airDate: null,
      programId: null,
      revision: 11,
      structureRevision: 9,
      fieldVersions: {},
    },
    items: [
      graphic("intro"),
      section("section-a"),
      graphic("a"),
      graphic("b", "a"),
      graphic("c"),
      section("section-b"),
      graphic("other"),
    ],
  };
  record.cuesheet.fieldVersions = Object.fromEntries(
    record.items.filter(isCuesheetGraphic).map((item) => [
      item.id,
      {
        baseline: 2,
        context: 4,
        data: Object.fromEntries([
          [sharedId, 5],
          ["job", 6],
        ]),
        overrides: Object.fromEntries([
          [nativeId, 7],
          ["native-x", 10],
        ]),
        editorOverrides: Object.fromEntries([
          [editorId, 8],
          ["name.align", 12],
        ]),
      },
    ]),
  );
  const publications = new Map<string, GraphicPublication>([
    [
      `${publication.definition.id}@${publication.definition.revision}`,
      publication,
    ],
  ]);
  return { record, publication, publications, sharedId, nativeId, editorId };
}

const usages = (record: CuesheetRecord) =>
  record.items.filter(isCuesheetGraphic);
const item = (record: CuesheetRecord, id = "a") =>
  present(usages(record).find((entry) => entry.id === id));
const inSession = (session: ItemEditorSession, id = "a") =>
  present(session.drafts.find((entry) => entry.id === id));
const open = (record: CuesheetRecord, id = "a") =>
  createItemEditorSession(record, usages(record), id);
const dataChange = (
  session: ItemEditorSession,
  id: string,
  key: string,
  value: string,
) => {
  const next = structuredClone(inSession(session, id));
  next.data.values = Object.fromEntries([
    ...Object.entries(next.data.values).filter(([field]) => field !== key),
    [key, value],
  ]);
  return changeItemSession(session, next);
};
const draftFor = (record: CuesheetRecord, id = "a"): TextDraft => ({
  base: record,
  item: item(record, id),
  values: {},
});
const pendingUsages = (
  record: CuesheetRecord,
  drafts: Record<string, TextDraft>,
) =>
  usages(record).map((usage) =>
    Object.hasOwn(drafts, usage.id)
      ? editedUsage(present(drafts[usage.id]))
      : usage,
  );
const namespaces = ["data", "overrides", "editorOverrides"] as const;
type Namespace = (typeof namespaces)[number];
const namespaceKey = (namespace: Namespace) =>
  namespace === "overrides" ? "native-opacity" : "headline";
function changeNamespace(
  usage: GraphicUsage,
  namespace: Namespace,
  remote = false,
) {
  const key = namespaceKey(namespace);
  if (namespace === "data")
    usage.data.values[key] = remote ? "서버 변경" : "세션 수정";
  else if (namespace === "overrides")
    usage.instance.overrides[key] = remote ? 0.3 : 0.6;
  else usage.instance.editorOverrides = { [key]: remote ? 72 : 64 };
}

describe("current cuesheet item editor sessions", () => {
  it("opens the containing section, including its graphic descendants and the initial undivided span", () => {
    const { record } = fixture();
    expect(open(record, "b").drafts.map((entry) => entry.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(open(record, "intro").drafts.map((entry) => entry.id)).toEqual([
      "intro",
    ]);
    expect(open(record, "other").drafts.map((entry) => entry.id)).toEqual([
      "other",
    ]);
    expect(() => open(record, "missing")).toThrow();
  });

  it("deeply separates the actual server source, the parent's pending baseline and editable drafts", () => {
    const { record } = fixture();
    const current = structuredClone(usages(record));
    present(current.find((entry) => entry.id === "a")).data.values.headline =
      "부모 미저장";
    const session = createItemEditorSession(record, current, "a");
    expect(item(session.source).data.values.headline).toBe("서버 이름");
    expect(present(session.baseline[0]).data.values.headline).toBe(
      "부모 미저장",
    );
    item(record).data.values.headline = "외부 원본 변경";
    present(current.find((entry) => entry.id === "a")).data.values.headline =
      "외부 부모 변경";
    inSession(session).data.values.headline = "세션 내부 변경";
    expect(item(session.source).data.values.headline).toBe("서버 이름");
    expect(present(session.baseline[0]).data.values.headline).toBe(
      "부모 미저장",
    );
  });

  it("coalesces one continuous batch and undoes or redoes changes across different items", () => {
    const { record } = fixture();
    let session = open(record);
    for (const value of [60, 62, 64]) {
      const next = structuredClone(inSession(session));
      next.instance.editorOverrides = { headline: value };
      session = changeItemSession(session, next, "size:a");
    }
    expect(session.past).toHaveLength(1);
    expect(changedItemUsages(session).map((entry) => entry.id)).toEqual(["a"]);
    session = dataChange(session, "b", "headline", "B 변경");
    expect(session.past).toHaveLength(2);
    const beforeTravel = canonicalJson(session);
    const undo = travelItemSession(session);
    expect(changedItemUsages(undo).map((entry) => entry.id)).toEqual(["a"]);
    expect(travelItemSession(undo, true).drafts).toEqual(session.drafts);
    expect(changedItemUsages(travelItemSession(undo))).toEqual([]);
    const fresh = dataChange(undo, "c", "job", "새 직함");
    expect(fresh.future).toEqual([]);
    expect(canonicalJson(session)).toBe(beforeTravel);
  });

  it("keeps original revision domains and refuses usage identity or context changes", () => {
    const { record } = fixture();
    const session = open(record);
    const changed = dataChange(session, "a", "headline", "변경");
    const original = inSession(session);
    const next = inSession(changed);
    expect([next.revision, next.instance.revision, next.data.revision]).toEqual(
      [original.revision, original.instance.revision, original.data.revision],
    );
    for (const mutate of [
      (usage: GraphicUsage) => {
        usage.id = "other";
      },
      (usage: GraphicUsage) => {
        usage.workspaceId = "foreign";
      },
      (usage: GraphicUsage) => {
        usage.cuesheetId = "other-cue";
      },
      (usage: GraphicUsage) => {
        usage.parentId = "b";
      },
      (usage: GraphicUsage) => {
        usage.title = "원본 제목 변경";
      },
      (usage: GraphicUsage) => {
        usage.instance.id = "replacement";
      },
      (usage: GraphicUsage) => {
        usage.instance.definitionRef.revision = 2;
      },
      (usage: GraphicUsage) => {
        usage.instance.variantId = "replacement";
      },
      (usage: GraphicUsage) => {
        usage.revision++;
      },
      (usage: GraphicUsage) => {
        usage.instance.revision++;
      },
      (usage: GraphicUsage) => {
        usage.data.revision++;
      },
    ]) {
      const tampered = structuredClone(original);
      mutate(tampered);
      expect(() => changeItemSession(session, tampered)).toThrow();
    }
    expect(changedItemUsages(session)).toEqual([]);
  });

  it("merges data, native and editor deltas by independent public IDs and retains original CAS tokens", () => {
    const { record, publications } = fixture();
    let session = dataChange(open(record), "a", "headline", "세션 이름");
    const next = structuredClone(inSession(session));
    next.instance.overrides = { "native-opacity": 0.6 };
    next.instance.editorOverrides = { headline: 64 };
    session = changeItemSession(session, next);
    const source = canonicalJson({
      record,
      session,
      publications: [...publications],
    });
    const result = applyItemSession(record, {}, session, publications);
    const draft = present(result.a);
    expect(draft.base).toEqual(session.source);
    expect(draft.item).toEqual(item(session.source));
    expect(draft.values).toEqual({ headline: "세션 이름" });
    expect(draft.overrides).toEqual({ "native-opacity": 0.6 });
    expect(draft.editorOverrides).toEqual({ headline: 64 });
    expect(textSave(draft)?.changes[0]?.fields).toEqual({
      expectedContextRevision: 4,
      data: [{ key: "headline", expectedRevision: 5 }],
      overrides: [{ key: "native-opacity", expectedRevision: 7 }],
      editorOverrides: [{ key: "headline", expectedRevision: 8 }],
    });
    expect(
      canonicalJson({ record, session, publications: [...publications] }),
    ).toBe(source);
  });

  it("preserves unrelated parent fields, pending sibling drafts and untouched revisions", () => {
    const { record, publications } = fixture();
    const parent = draftFor(record);
    parent.values.job = "부모 직함";
    parent.overrides = { "native-x": 17 };
    const parents = {
      a: parent,
      other: {
        ...draftFor(record, "other"),
        values: { headline: "다른 섹션" },
      },
    };
    const session = dataChange(
      createItemEditorSession(record, pendingUsages(record, parents), "a"),
      "a",
      "headline",
      "세션 이름",
    );
    const before = canonicalJson(parents);
    const result = applyItemSession(record, parents, session, publications);
    expect(editedUsage(present(result.a)).data.values).toEqual({
      headline: "세션 이름",
      job: "부모 직함",
    });
    expect(result.a?.overrides).toEqual({ "native-x": 17 });
    expect(result.a?.base).toEqual(parent.base);
    expect(result.a?.item).toEqual(parent.item);
    expect(result.other).toEqual(parents.other);
    expect(canonicalJson(parents)).toBe(before);
  });

  it("keeps edits made after opening in another namespace with the identical public ID", () => {
    const { record, publications } = fixture();
    const session = dataChange(open(record), "a", "headline", "세션 문구");
    const parent = draftFor(record);
    parent.overrides = { "native-opacity": 0.3 };
    parent.editorOverrides = { headline: 72 };
    const result = applyItemSession(
      record,
      { a: parent },
      session,
      publications,
    );
    expect(result.a?.values).toEqual({ headline: "세션 문구" });
    expect(result.a?.overrides).toEqual({ "native-opacity": 0.3 });
    expect(result.a?.editorOverrides).toEqual({ headline: 72 });
  });

  it("conflicts with a later parent edit of the touched field while preserving the parent unchanged", () => {
    const { record, publications } = fixture();
    const parent = { ...draftFor(record), values: { headline: "부모 시작값" } };
    const session = dataChange(
      createItemEditorSession(
        record,
        pendingUsages(record, { a: parent }),
        "a",
      ),
      "a",
      "headline",
      "세션 수정값",
    );
    parent.values.headline = "늦게 들어온 부모 수정";
    const before = canonicalJson(parent);
    expect(() =>
      applyItemSession(record, { a: parent }, session, publications),
    ).toThrow();
    expect(canonicalJson(parent)).toBe(before);
  });

  it.each(namespaces)(
    "rejects a stale %s token even if the visible field value returned to its old value",
    (namespace) => {
      const { record, publications } = fixture();
      const entry = open(record);
      const next = structuredClone(inSession(entry));
      changeNamespace(next, namespace);
      const session = changeItemSession(entry, next);
      const current = structuredClone(record);
      item(current).revision++;
      present(present(current.cuesheet.fieldVersions?.a)[namespace])[
        namespaceKey(namespace)
      ] = 13;
      expect(item(current).data).toEqual(item(record).data);
      expect(item(current).instance).toEqual(item(record).instance);
      expect(() =>
        applyItemSession(current, {}, session, publications),
      ).toThrow();
    },
  );

  it.each(namespaces)(
    "rejects a changed current %s field even when its token was not advanced",
    (namespace) => {
      const { record, publications } = fixture();
      const entry = open(record);
      const next = structuredClone(inSession(entry));
      changeNamespace(next, namespace);
      const session = changeItemSession(entry, next);
      const current = structuredClone(record);
      changeNamespace(item(current), namespace, true);
      expect(() =>
        applyItemSession(current, {}, session, publications),
      ).toThrow();
    },
  );

  it("preserves a newer untouched server field without replacing the session's touched-field CAS", () => {
    const { record, publications } = fixture();
    const session = dataChange(open(record), "a", "headline", "세션 수정");
    const current = structuredClone(record);
    item(current).revision++;
    item(current).data.values.job = "서버 최신 직함";
    present(current.cuesheet.fieldVersions?.a).data.job = 13;
    const result = applyItemSession(current, {}, session, publications);
    expect(result.a?.values).toEqual({ headline: "세션 수정" });
    expect(editedUsage(present(result.a)).data.values.job).toBe(
      "서버 최신 직함",
    );
    expect(result.a?.item.revision).toBe(item(record).revision);
    expect(result.a?.item.data.revision).toBe(item(record).data.revision);
    expect(result.a?.base.cuesheet.fieldVersions?.a?.data.job).toBe(6);
    expect(textSave(present(result.a))?.changes[0]?.fields?.data).toEqual([
      { key: "headline", expectedRevision: 5 },
    ]);
  });

  it.each(namespaces)(
    "rejects an older parent %s token even when parent values match the baseline",
    (namespace) => {
      const { record, publications } = fixture();
      const stale = structuredClone(record);
      present(present(stale.cuesheet.fieldVersions?.a)[namespace])[
        namespaceKey(namespace)
      ] = 2;
      const parent = draftFor(stale);
      const entry = createItemEditorSession(
        record,
        pendingUsages(record, { a: parent }),
        "a",
      );
      const next = structuredClone(inSession(entry));
      changeNamespace(next, namespace);
      const session = changeItemSession(entry, next);
      expect(() =>
        applyItemSession(record, { a: parent }, session, publications),
      ).toThrow();
    },
  );

  it.each([
    ["__proto__", "native"],
    ["__proto__", "editor"],
    ["constructor", "native"],
    ["constructor", "editor"],
  ] as const)(
    "preserves own %s keys in %s deltas and emits explicit undefined resets",
    (key, namespace) => {
      const { record, publications, nativeId, editorId } = fixture(
        key,
        namespace,
      );
      const original = item(record);
      original.instance.overrides = Object.fromEntries([[nativeId, 0.4]]);
      original.instance.editorOverrides = Object.fromEntries([[editorId, 70]]);
      const entry = open(record);
      const next = structuredClone(inSession(entry));
      next.data.values = Object.fromEntries(
        Object.entries(next.data.values).filter(([field]) => field !== key),
      );
      next.instance.overrides = {};
      next.instance.editorOverrides = {};
      const session = changeItemSession(entry, next);
      const result = applyItemSession(record, {}, session, publications);
      const draft = present(result.a);
      for (const [delta, publicId] of [
        [draft.values, key],
        [draft.overrides, nativeId],
        [draft.editorOverrides, editorId],
      ] as const) {
        expect(Object.hasOwn(present(delta), publicId)).toBe(true);
        expect(present(delta)[publicId]).toBeUndefined();
        expect(Object.getPrototypeOf(delta)).toBe(Object.prototype);
      }
      const resolved = editedUsage(draft);
      expect(Object.hasOwn(resolved.data.values, key)).toBe(false);
      expect(Object.hasOwn(resolved.instance.overrides, nativeId)).toBe(false);
      expect(
        Object.hasOwn(resolved.instance.editorOverrides ?? {}, editorId),
      ).toBe(false);
      expect(Object.hasOwn(original.data.values, key)).toBe(true);
    },
  );

  it.each([
    ["__proto__", "native"],
    ["__proto__", "editor"],
    ["constructor", "native"],
    ["constructor", "editor"],
  ] as const)(
    "writes own %s deltas in %s without prototype mutation",
    (key, namespace) => {
      const { record, publications, nativeId, editorId } = fixture(
        key,
        namespace,
      );
      const entry = open(record);
      const next = structuredClone(inSession(entry));
      next.data.values = Object.fromEntries([
        [key, "자체 키 문구"],
        ["job", "서버 직함"],
      ]);
      next.instance.overrides = Object.fromEntries([[nativeId, 0.4]]);
      next.instance.editorOverrides = Object.fromEntries([[editorId, 70]]);
      const result = applyItemSession(
        record,
        {},
        changeItemSession(entry, next),
        publications,
      );
      const draft = present(result.a);
      for (const [delta, publicId] of [
        [draft.values, key],
        [draft.overrides, nativeId],
        [draft.editorOverrides, editorId],
      ] as const) {
        expect(Object.hasOwn(present(delta), publicId)).toBe(true);
        expect(Object.getPrototypeOf(delta)).toBe(Object.prototype);
      }
      expect(draft.values[key]).toBe("자체 키 문구");
      expect(draft.overrides?.[nativeId]).toBe(0.4);
      expect(draft.editorOverrides?.[editorId]).toBe(70);
      expect(textSave(draft)?.changes[0]?.fields?.editorOverrides).toEqual([
        { key: editorId, expectedRevision: 8 },
      ]);
    },
  );

  it("rejects missing or retargeted fixed publications and removed edited items", () => {
    const { record, publication, publications } = fixture();
    const session = dataChange(open(record), "a", "headline", "세션 수정");
    expect(() => applyItemSession(record, {}, session, new Map())).toThrow();
    const wrong = structuredClone(publication);
    wrong.definition.revision = 2;
    expect(() =>
      applyItemSession(
        record,
        {},
        session,
        new Map([[`${publication.definition.id}@1`, wrong]]),
      ),
    ).toThrow();
    const current = structuredClone(record);
    item(current).instance.definitionRef.revision = 2;
    expect(() =>
      applyItemSession(current, {}, session, publications),
    ).toThrow();
    current.items = current.items.filter((entry) => entry.id !== "a");
    expect(() =>
      applyItemSession(current, {}, session, publications),
    ).toThrow();
  });

  it("rejects structure and context ABA tokens even after visible items return to their original structure", () => {
    const { record, publications } = fixture();
    const session = dataChange(open(record), "a", "headline", "세션 수정");
    const movedBack = structuredClone(record);
    movedBack.cuesheet.structureRevision = 11;
    expect(movedBack.items).toEqual(record.items);
    expect(() =>
      applyItemSession(movedBack, {}, session, publications),
    ).toThrow();
    const contextBack = structuredClone(record);
    present(contextBack.cuesheet.fieldVersions?.a).context = 12;
    expect(item(contextBack)).toEqual(item(record));
    expect(() =>
      applyItemSession(contextBack, {}, session, publications),
    ).toThrow();
  });

  it("rejects an unpublished field, invalid value or inherited lock without partially applying other items", () => {
    const { record, publication, publications } = fixture();
    let session = dataChange(open(record), "a", "headline", "유효한 A 수정");
    const next = structuredClone(inSession(session, "b"));
    next.instance.editorOverrides = { "not-public": 72 };
    session = changeItemSession(session, next);
    const before = canonicalJson({ record, session });
    expect(() => applyItemSession(record, {}, session, publications)).toThrow();
    expect(canonicalJson({ record, session })).toBe(before);
    const invalid = structuredClone(inSession(open(record)));
    invalid.instance.overrides = { "native-opacity": 1.5 };
    expect(() =>
      applyItemSession(
        record,
        {},
        changeItemSession(open(record), invalid),
        publications,
      ),
    ).toThrow();
    const locked = structuredClone(publication);
    const group = present(
      locked.definition.editorSource?.document.groups.find(
        (entry) => entry.id === "identity-group",
      ),
    );
    group.locked = true;
    locked.definition.base = compileStaticEditor(
      locked.definition.editorSource,
      locked.definition.base,
    );
    for (const node of locked.definition.editorSource?.document.elements ?? [])
      present(
        locked.elementMetadata.find((metadata) => metadata.nodeId === node.id),
      ).locked = staticEditorNodeLocked(
        present(locked.definition.editorSource).document,
        node,
      );
    const lockedNext = structuredClone(inSession(open(record)));
    lockedNext.instance.editorOverrides = { headline: 72 };
    expect(() =>
      applyItemSession(
        record,
        {},
        changeItemSession(open(record), lockedNext),
        new Map([[`${locked.definition.id}@1`, locked]]),
      ),
    ).toThrow();
    const nativeLocked = structuredClone(inSession(open(record)));
    nativeLocked.instance.overrides = { "native-opacity": 0.4 };
    expect(() =>
      applyItemSession(
        record,
        {},
        changeItemSession(open(record), nativeLocked),
        new Map([[`${locked.definition.id}@1`, locked]]),
      ),
    ).toThrow();
  });

  it("returns no new parent draft after a value is restored or all session edits are undone", () => {
    const { record, publications } = fixture();
    const entry = open(record);
    const changed = dataChange(entry, "a", "headline", "임시 수정");
    const restored = dataChange(changed, "a", "headline", "서버 이름");
    expect(changedItemUsages(restored)).toEqual([]);
    expect(applyItemSession(record, {}, restored, publications)).toEqual({});
    expect(
      applyItemSession(record, {}, travelItemSession(changed), publications),
    ).toEqual({});
    expect(
      changeItemSession(entry, structuredClone(inSession(entry))).past,
    ).toEqual([]);
  });

  it.each(namespaces)(
    "removes an existing parent draft after its last pending %s value is restored, preserving siblings and all input baselines",
    (namespace) => {
      const { record, publications } = fixture();
      const parent = draftFor(record);
      const key = namespaceKey(namespace);
      if (namespace === "data") parent.values[key] = "부모 미저장 문구";
      else if (namespace === "overrides") parent.overrides = { [key]: 0.6 };
      else parent.editorOverrides = { [key]: 64 };
      const parents = {
        a: parent,
        b: { ...draftFor(record, "b"), values: { headline: "형제 미저장" } },
        other: {
          ...draftFor(record, "other"),
          values: { headline: "다른 섹션 미저장" },
        },
      };
      const entry = createItemEditorSession(
        record,
        pendingUsages(record, parents),
        "a",
      );
      const next = structuredClone(inSession(entry));
      if (namespace === "data")
        next.data.values[key] = present(item(record).data.values[key]);
      else if (namespace === "overrides") delete next.instance.overrides[key];
      else delete present(next.instance.editorOverrides)[key];
      const session = changeItemSession(entry, next);
      const current = structuredClone(record);
      current.cuesheet.revision++;
      item(current).revision++;
      item(current).data.values.job = "늦게 저장된 서버 직함";
      present(current.cuesheet.fieldVersions?.a).data.job = 19;
      item(current, "other").revision++;
      item(current, "other").data.values.job = "다른 항목 최신 서버 직함";
      present(current.cuesheet.fieldVersions?.other).data.job = 20;
      const before = structuredClone({
        current,
        parents,
        session,
        publications,
      });

      const result = applyItemSession(current, parents, session, publications);

      expect(changedItemUsages(session).map((usage) => usage.id)).toEqual([
        "a",
      ]);
      expect(Object.hasOwn(result, "a")).toBe(false);
      expect(result.b).toEqual(parents.b);
      expect(result.other).toEqual(parents.other);
      expect(item(current).data.values.job).toBe("늦게 저장된 서버 직함");
      expect(item(current, "other").data.values.job).toBe(
        "다른 항목 최신 서버 직함",
      );
      expect(parent.base).toBe(record);
      expect({ current, parents, session, publications }).toEqual(before);
    },
  );

  it.each(namespaces)(
    "retains a parent with an explicit deletion in another namespace after its pending %s value is restored, using the old CAS base",
    (namespace) => {
      const { record, publications } = fixture();
      item(record).instance.overrides = { "native-opacity": 0.4 };
      item(record).instance.editorOverrides = { headline: 70 };
      const parent = draftFor(record);
      if (namespace === "data") {
        parent.values.headline = "부모 미저장 문구";
        parent.overrides = { "native-opacity": undefined };
      } else if (namespace === "overrides") {
        parent.overrides = { "native-opacity": 0.6 };
        parent.editorOverrides = { headline: undefined };
      } else {
        parent.editorOverrides = { headline: 64 };
        parent.values.job = undefined;
      }
      const parents = {
        a: parent,
        b: { ...draftFor(record, "b"), values: { headline: "형제 미저장" } },
      };
      const entry = createItemEditorSession(
        record,
        pendingUsages(record, parents),
        "a",
      );
      const next = structuredClone(inSession(entry));
      if (namespace === "data") next.data.values.headline = "서버 이름";
      else if (namespace === "overrides")
        next.instance.overrides["native-opacity"] = 0.4;
      else present(next.instance.editorOverrides).headline = 70;
      const session = changeItemSession(entry, next);
      const current = structuredClone(record);
      current.cuesheet.revision++;
      item(current).revision++;
      const before = structuredClone({
        current,
        parents,
        session,
        publications,
      });

      const result = applyItemSession(current, parents, session, publications);
      const remaining = present(result.a);
      const expectedFields = {
        expectedContextRevision: 4,
        data:
          namespace === "editorOverrides"
            ? [{ key: "job", expectedRevision: 6 }]
            : [],
        overrides:
          namespace === "data"
            ? [{ key: "native-opacity", expectedRevision: 7 }]
            : [],
        ...(namespace === "overrides"
          ? { editorOverrides: [{ key: "headline", expectedRevision: 8 }] }
          : {}),
      };
      const remainingDelta =
        namespace === "data"
          ? present(remaining.overrides)
          : namespace === "overrides"
            ? present(remaining.editorOverrides)
            : remaining.values;
      const remainingKey =
        namespace === "data"
          ? "native-opacity"
          : namespace === "overrides"
            ? "headline"
            : "job";
      expect(Object.hasOwn(remainingDelta, remainingKey)).toBe(true);
      expect(remainingDelta[remainingKey]).toBeUndefined();
      expect(remaining.base).toBe(parent.base);
      expect(remaining.item).toBe(parent.item);
      expect(remaining.item.revision).toBe(item(record).revision);
      expect(textSave(remaining)?.changes[0]?.expectedRevision).toBe(
        item(record).revision,
      );
      expect(textSave(remaining)?.changes[0]?.fields).toEqual(expectedFields);
      expect(result.b).toEqual(parents.b);
      expect({ current, parents, session, publications }).toEqual(before);
    },
  );

  it("detaches an actual pinned photo reference while keeping editor fit in its separate namespace", () => {
    const { record, publication, publications } = fixture();
    const asset = present(publication.definition.base.assets[0]);
    const field = present(
      publication.definition.base.fields.find(
        (entry) => entry.type === "image",
      ),
    );
    const fit = present(
      publication.definition.editorExposedProperties?.find(
        (entry) => entry.property === "fit",
      ),
    );
    const photo = {
      type: "asset" as const,
      asset: { id: asset.id, revision: asset.revision },
    };
    const entry = open(record);
    const next = structuredClone(inSession(entry));
    next.data.values[field.id] = photo;
    next.instance.editorOverrides = { [fit.id]: "contain" };
    const session = changeItemSession(entry, next);
    // The caller's supplied object is detached before it becomes session state.
    photo.asset.id = "caller-mutated-reference";
    expect(inSession(session).data.values[field.id]).toEqual({
      type: "asset",
      asset: { id: asset.id, revision: asset.revision },
    });
    const before = canonicalJson({ record, session, publication });
    const result = applyItemSession(record, {}, session, publications);
    const draft = present(result.a);
    expect(draft.values[field.id]).toEqual({
      type: "asset",
      asset: { id: asset.id, revision: asset.revision },
    });
    expect(draft.editorOverrides).toEqual({ [fit.id]: "contain" });
    expect(textSave(draft)?.changes[0]?.fields).toEqual({
      expectedContextRevision: 4,
      data: [{ key: field.id, expectedRevision: 2 }],
      overrides: [],
      editorOverrides: [{ key: fit.id, expectedRevision: 2 }],
    });
    expect(canonicalJson({ record, session, publication })).toBe(before);
  });

  it("deletes only a photo data field and preserves existing fit plus a later native adjustment", () => {
    const { record, publication, publications } = fixture();
    const asset = present(publication.definition.base.assets[0]);
    const field = present(
      publication.definition.base.fields.find(
        (entry) => entry.type === "image",
      ),
    );
    const fit = present(
      publication.definition.editorExposedProperties?.find(
        (entry) => entry.property === "fit",
      ),
    );
    item(record).data.values[field.id] = {
      type: "asset",
      asset: { id: asset.id, revision: asset.revision },
    };
    const parent = draftFor(record);
    parent.editorOverrides = { [fit.id]: "contain" };
    const entry = createItemEditorSession(
      record,
      pendingUsages(record, { a: parent }),
      "a",
    );
    const next = structuredClone(inSession(entry));
    delete next.data.values[field.id];
    const session = changeItemSession(entry, next);
    parent.overrides = { "native-opacity": 0.3 };
    const result = applyItemSession(
      record,
      { a: parent },
      session,
      publications,
    );
    const draft = present(result.a);
    expect(Object.hasOwn(draft.values, field.id)).toBe(true);
    expect(draft.values[field.id]).toBeUndefined();
    expect(Object.hasOwn(editedUsage(draft).data.values, field.id)).toBe(false);
    expect(draft.overrides).toEqual({ "native-opacity": 0.3 });
    expect(draft.editorOverrides).toEqual({ [fit.id]: "contain" });
    expect(textSave(draft)?.changes[0]?.fields?.data).toEqual([
      { key: field.id, expectedRevision: 2 },
    ]);
    expect(Object.hasOwn(item(record).data.values, field.id)).toBe(true);
  });
});

it("keeps a pending native start when item editing cancels the parent's only text change", () => {
  const { record, publication, publications } = fixture();
  const source = present(publication.definition.editorSource);
  source.document.motion = {
    steps: [{ id: "hold", name: "유지", tracks: [] }],
    out: { preset: "fade", easing: "linear", durationMs: 300 },
  };
  const parents = {
    a: {
      ...draftFor(record),
      values: { headline: "부모 입력" },
      motionStep: "hold",
    },
  };
  const session = createItemEditorSession(
    record,
    pendingUsages(record, parents),
    "a",
  );
  const next = dataChange(session, "a", "headline", "서버 이름");
  const applied = present(
    applyItemSession(record, parents, next, publications).a,
  );
  expect(applied.values).toEqual({});
  expect(editedUsage(applied).motionStep).toBe("hold");
  expect(textSave(applied)?.changes[0]?.fields?.motionStep).toBeDefined();
});

it("takes a newer saved native start as baseline when applying an unrelated item-editor change", () => {
  const { record, publication, publications } = fixture();
  const source = present(publication.definition.editorSource);
  source.document.motion = {
    steps: [{ id: "hold", name: "유지", tracks: [] }],
    out: { preset: "fade", easing: "linear", durationMs: 300 },
  };
  const session = dataChange(open(record), "a", "headline", "세션 문구");
  const latest = structuredClone(record);
  item(latest).motionStep = "hold";
  item(latest).revision++;
  present(latest.cuesheet.fieldVersions?.a).motionStep = item(latest).revision;
  const applied = present(
    applyItemSession(latest, {}, session, publications).a,
  );
  expect(editedUsage(applied).motionStep).toBe("hold");
  expect(textSave(applied)?.changes[0]?.fields?.motionStep).toBeUndefined();
});
