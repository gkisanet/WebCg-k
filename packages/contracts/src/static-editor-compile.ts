import { authoringSceneSchema } from "./authoring-scene";
import type { SceneDocument, SceneElement } from "./scene";
import type { StaticAppearance } from "./static-appearance";
import { requiresImageOutputRuntime } from "./static-appearance";
import {
  editorFontWeight,
  type StaticEditorGroup,
  type StaticEditorNode,
  type StaticEditorSource,
  staticEditorFontStyle,
  staticEditorGroupMatrix,
  staticEditorSourceSchema,
} from "./static-editor";
import { compoundGeometry } from "./static-geometry";
import {
  resolveStaticEditorImage,
  staticEditorImageSource,
} from "./static-image-output";
import { canonicalJson } from "./values";

type Catalog = Pick<SceneDocument, "id" | "revision" | "fonts" | "assets"> &
  Partial<Pick<SceneDocument, "assetFamilies">>;
const alphaColor = (color: string, opacity: number) =>
  color +
  Math.round((opacity / 100) * 255)
    .toString(16)
    .padStart(2, "0");

/** Deterministic projection of the reviewed editor. Its editable source is retained
 * alongside the Scene; the service rejects a caller's unrelated output snapshot. */
export function compileStaticEditor(
  sourceValue: unknown,
  catalog: Catalog,
): SceneDocument {
  const source = staticEditorSourceSchema.parse(sourceValue);
  const doc = source.document;
  if (
    source.assetFamilies !== undefined &&
    canonicalJson(source.assetFamilies) !==
      canonicalJson(catalog.assetFamilies ?? [])
  )
    throw new Error("editor_family_catalog_mismatch");
  function fontReference(family: string, weight: number) {
    const binding = source.fonts.find(
      (f) => f.family === family && f.weight === weight,
    );
    const font = catalog.fonts.find(
      (f) => f.id === binding?.font.id && f.revision === binding.font.revision,
    );
    if (
      !font ||
      font.weight !== weight ||
      font.style !== staticEditorFontStyle(family)
    )
      throw new Error(`editor_font_unresolved: ${family} ${weight}`);
    return { id: font.id, revision: font.revision };
  }
  for (const binding of source.fonts) {
    const font = catalog.fonts.find(
      (f) => f.id === binding.font.id && f.revision === binding.font.revision,
    );
    if (
      !font ||
      font.weight !== binding.weight ||
      font.style !== staticEditorFontStyle(binding.family)
    )
      throw new Error(
        `editor_font_catalog_mismatch: ${binding.family} ${binding.weight}`,
      );
  }
  const imageSource = (node: StaticEditorNode) =>
    staticEditorImageSource(source, catalog, node);
  const elements: SceneElement[] = doc.elements.map((node) => {
    const appearance: StaticAppearance = {};
    if (node.type !== "image") {
      appearance.gradient = node.fill
        ? {
            ...node.fill,
            stops: [...node.fill.stops]
              .sort((a, b) => a.offset - b.offset)
              .map((s) => ({
                offset: s.offset / 100,
                color: s.color,
                opacity: s.opacity / 100,
              })),
          }
        : null;
      appearance.stroke = node.stroke?.enabled
        ? {
            width: node.stroke.width,
            color: node.stroke.color,
            opacity: node.stroke.opacity / 100,
          }
        : null;
    }
    if (node.type === "rect") {
      appearance.radius = node.radius;
      if (node.compound) {
        const compound = node.compound;
        // Bound work before allocating curves or calling polygon clipping. The
        // output parser's vertex limit alone would be too late for hostile input.
        const cost = compound.sources.reduce((total, { node: shape }) => {
          const radius = Math.min(
            shape.radius,
            shape.width / 2,
            shape.height / 2,
          );
          const steps =
            radius > 0
              ? Math.max(
                  4,
                  Math.ceil(
                    Math.PI /
                      2 /
                      (2 * Math.acos(1 - Math.min(0.1 / radius, 1))),
                  ),
                )
              : 0;
          return total + (steps ? (steps + 1) * 4 : 4);
        }, 0);
        if (cost > 65536) throw new Error("editor_geometry_budget_exceeded");
        appearance.rings = compoundGeometry(compound).flatMap((polygon) =>
          polygon.map((ring) =>
            ring.map(
              ([x, y]) =>
                [
                  (x * node.width) / compound.width,
                  (y * node.height) / compound.height,
                ] as [number, number],
            ),
          ),
        );
      }
    }
    if (node.type === "text") {
      if (node.textMetrics !== "scene" || (node.textFit ?? "none") !== "none")
        appearance.text = {
          mode: node.textFit ?? "none",
          minimum: node.minFontSize ?? 24,
          maxLines: node.maxLines ?? 2,
          trackingPercent: node.letterSpacing ?? 0,
          leadingPercent: node.lineHeight ?? 125,
          ...(node.textMetrics === "scene" ? { metrics: "node" as const } : {}),
        };
      if (node.contentDefault !== "field") appearance.contentDefault = "node";
    }
    if (node.type === "image") {
      if (source.emptyImage) appearance.emptyImage = { ...source.emptyImage };
      appearance.imageAdjust = node.imageAdjust ?? {
        brightness: 0,
        contrast: 0,
        saturation: 0,
      };
      if (node.contentDefault !== "field") appearance.contentDefault = "node";
    }
    const common = {
      id: node.id,
      ...(node.parentTransform
        ? { affineTransform: node.parentTransform }
        : {}),
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
      rotationDeg: node.rotation,
      origin: { x: 0.5, y: 0.5 },
      opacity: node.hidden ? 0 : node.opacity / 100,
      clip: null,
      mask: null,
      blendMode: "normal" as const,
      effects: node.shadow?.enabled
        ? [
            {
              id: "editor-shadow",
              type: "dropShadow" as const,
              enabled: true,
              sigma: node.shadow.blur / 2,
              offsetX: node.shadow.x,
              offsetY: node.shadow.y,
              color: alphaColor(node.shadow.color, node.shadow.opacity),
            },
          ]
        : [],
      layoutItem: null,
      appearance,
    };
    if (node.type === "rect")
      return { ...common, type: "rect", fill: node.color };
    if (node.type === "image") {
      const projected = resolveStaticEditorImage(source, catalog, node);
      if (projected.imageOutput) appearance.imageOutput = projected.imageOutput;
      return {
        ...common,
        type: "image",
        fieldId: node.fieldId ?? null,
        source: projected.source,
        fit: node.fit,
        crop: projected.crop,
      };
    }
    const family = node.fontFamily ?? "suit",
      weight = editorFontWeight(node);
    const binding = source.fonts.find(
      (f) => f.family === family && f.weight === weight,
    );
    const font = catalog.fonts.find(
      (f) => f.id === binding?.font.id && f.revision === binding.font.revision,
    );
    if (
      !font ||
      font.weight !== weight ||
      font.style !== staticEditorFontStyle(family)
    )
      throw new Error(
        `editor_font_unresolved: ${node.id} (${family} ${weight})`,
      );
    return {
      ...common,
      type: "text",
      fieldId: node.fieldId ?? null,
      text: node.text,
      font: { id: font.id, revision: font.revision },
      fontSize: node.fontSize,
      lineHeight: (node.fontSize * (node.lineHeight ?? 125)) / 100,
      letterSpacing:
        node.textMetrics === "scene"
          ? (node.fontSize * (node.letterSpacing ?? 0)) / 100
          : 0,
      align: node.align,
      verticalAlign: node.verticalAlign ?? "top",
      wrap: node.wrap ?? "none",
      overflow: "clip",
      color: node.color,
      layoutText: null,
      textFormatting: node.textFormatting
        ? {
            sourceText: node.textFormatting.sourceText,
            runs: node.textFormatting.runs.map((run) => {
              const { font, ...style } = run.style;
              return {
                ...run,
                style: font
                  ? { ...style, font: fontReference(font.family, font.weight) }
                  : style,
              };
            }),
          }
        : null,
    };
  });
  for (const group of doc.groups.filter((g) => g.flow)) {
    for (const node of elements.filter(
      (n) => doc.elements.find((e) => e.id === n.id)?.groupId === group.id,
    )) {
      if (node.type !== "text" || !group.frame) continue;
      node.x = node.y = 0;
      node.height = Math.max(node.height, node.fontSize * 1.8);
      node.letterSpacing =
        (node.fontSize * (node.appearance?.text?.trackingPercent ?? 0)) / 100;
      node.layoutItem = {
        width: { mode: "hug", min: 1, max: group.frame.baseWidth },
        height: {
          mode: "fixed",
          min: 1,
          max: Math.max(group.frame.baseHeight, node.height),
        },
      };
      node.layoutText = { overflow: "error", maxLines: 1 };
    }
  }
  const transformed =
    doc.elements.some((n) => n.parentTransform !== undefined) ||
    doc.groups.some(
      (g) =>
        g.frame !== undefined ||
        g.groupId !== undefined ||
        g.parentTransform !== undefined ||
        g.hidden !== undefined ||
        g.locked !== undefined,
    );
  let output = elements;
  if (transformed) {
    const groups = new Map(doc.groups.map((g) => [g.id, g]));
    const projected = new Map(elements.map((n) => [n.id, n]));
    // A group is a single stacking atom at its earliest member. Sibling atoms
    // retain document.elements order. The editor makes members contiguous when
    // grouping/reordering so entering a group never paints across a sibling.
    const order = new Map<string, number>();
    doc.elements.forEach((n, index) => {
      order.set(n.id, index);
      let group = n.groupId && groups.get(n.groupId);
      while (group) {
        order.set(group.id, Math.min(order.get(group.id) ?? Infinity, index));
        group = group.groupId && groups.get(group.groupId);
      }
    });
    const children = (parentId: string | undefined): SceneElement[] => {
      const atoms: {
        id: string;
        element?: SceneElement;
        group?: StaticEditorGroup;
      }[] = [];
      for (const n of doc.elements)
        if (n.groupId === parentId)
          atoms.push({ id: n.id, element: projected.get(n.id) });
      for (const g of doc.groups)
        if (g.groupId === parentId) atoms.push({ id: g.id, group: g });
      atoms.sort(
        (a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity),
      );
      return atoms.map((atom) => {
        if (atom.element) return atom.element;
        const g = atom.group;
        if (!g) throw new Error("editor_group_unresolved");
        const members = children(g.id);
        return {
          id: g.id,
          type: "group",
          ...(g.autoBox ? { autoBox: g.autoBox } : {}),
          ...(g.flow?.align === "baseline" ? { flowBaseline: true } : {}),
          x: 0,
          y: 0,
          width: g.frame?.baseWidth ?? doc.width,
          height: g.flow
            ? Math.max(
                g.frame?.baseHeight ?? 1,
                ...members.map((n) => n.height),
              )
            : (g.frame?.baseHeight ?? doc.height),
          rotationDeg: 0,
          origin: { x: 0, y: 0 },
          affineTransform: staticEditorGroupMatrix(g),
          opacity: g.hidden ? 0 : (g.frame?.opacity ?? 100) / 100,
          clip: null,
          mask: null,
          blendMode: "normal",
          effects: [],
          layoutItem: null,
          layout: g.flow
            ? {
                direction: "row",
                gap: g.flow.gap,
                padding: { top: 0, right: 0, bottom: 0, left: 0 },
                align:
                  g.flow.align === "middle"
                    ? "center"
                    : g.flow.align === "bottom"
                      ? "end"
                      : "start",
              }
            : null,
          background: null,
          children: members,
        };
      });
    };
    output = children(undefined);
  }
  const fields = (doc.fields ?? []).map((field) => {
    const node = doc.elements.find((n) => n.fieldId === field.id);
    if (field.required !== undefined) {
      const { required, default: value, defaultPreviewSource, ...base } = field;
      if (defaultPreviewSource !== undefined) {
        const refs =
          typeof value !== "object"
            ? []
            : value.type === "asset"
              ? [value.asset]
              : ((catalog.assetFamilies ?? [])
                  .find(
                    (f) =>
                      f.id === value.family.id &&
                      f.revision === value.family.revision,
                  )
                  ?.variants.map((v) => v.asset) ?? []);
        if (
          !refs.some((ref) =>
            catalog.assets.some(
              (a) =>
                a.id === ref.id &&
                a.revision === ref.revision &&
                a.url === defaultPreviewSource,
            ),
          )
        )
          throw new Error(`editor_field_image_catalog_mismatch: ${field.id}`);
      }
      return {
        ...base,
        type: field.type === "text" ? ("string" as const) : ("image" as const),
        required,
        ...(value === undefined ? {} : { default: value }),
      };
    }
    if (field.type === "text")
      return {
        ...field,
        type: "string" as const,
        required: false,
        default: node?.text ?? "",
      };
    // An unbound field still has a valid empty picture default and can be reused
    // without silently changing its type or discarding it from the input form.
    return {
      ...field,
      type: "image" as const,
      required: false,
      default: imageSource(
        node ?? ({ id: field.id, source: "" } as StaticEditorNode),
      ),
    };
  });
  return authoringSceneSchema.parse({
    schemaVersion:
      doc.elements.some(
        (n) => n.textFit === "scale-x" || n.fill?.edgeFade !== undefined,
      ) || doc.groups.some((g) => g.flow?.align === "baseline")
        ? 10
        : doc.groups.some((g) => g.autoBox)
          ? 9
          : elements.some(
                (node) =>
                  node.type !== "group" &&
                  requiresImageOutputRuntime(node.appearance),
              )
            ? 8
            : transformed
              ? 7
              : 6,
    id: catalog.id,
    revision: catalog.revision,
    fonts: catalog.fonts,
    assets: catalog.assets,
    background: doc.background ?? "#00000000",
    width: doc.width,
    height: doc.height,
    assetFamilies: source.assetFamilies ?? [],
    fields,
    elements: output,
  });
}

export function staticEditorMetadataError(
  source: StaticEditorSource,
  labels: readonly {
    nodeId: string;
    label: string;
    locked: boolean;
  }[],
): string | null {
  const expected = source.document.elements.map((n) => ({
    nodeId: n.id,
    label: n.name || n.id,
    locked: staticEditorNodeLocked(source.document, n),
  }));
  const byId = <T extends { nodeId: string }>(rows: readonly T[]) =>
    [...rows].sort((a, b) =>
      a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0,
    );
  return canonicalJson(byId(expected)) === canonicalJson(byId(labels))
    ? null
    : "편집 원본의 요소 이름·잠금과 표시 정보가 다릅니다.";
}

/** A source node cannot bypass an ancestor's authoring lock through item APIs. */
export function staticEditorNodeLocked(
  document: StaticEditorSource["document"],
  node: StaticEditorNode,
): boolean {
  if (node.locked) return true;
  const groups = new Map(document.groups.map((g) => [g.id, g]));
  let group = node.groupId && groups.get(node.groupId);
  while (group) {
    if (group.locked) return true;
    group = group.groupId && groups.get(group.groupId);
  }
  return false;
}

export function staticEditorProjectionError(
  source: StaticEditorSource,
  document: SceneDocument,
): string | null {
  try {
    return canonicalJson(compileStaticEditor(source, document)) ===
      canonicalJson(document)
      ? null
      : "편집 원본과 출력 문서가 다릅니다.";
  } catch (error) {
    return error instanceof Error
      ? error.message
      : "편집 원본과 출력 문서를 대조할 수 없습니다.";
  }
}
