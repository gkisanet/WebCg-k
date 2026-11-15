import {
  type GraphicPublication,
  type GraphicUsage,
  staticEditorNodeLocked,
  validateGraphicUsage,
} from "@webcg/contracts";
import { editorAdjustedUsage } from "../cuesheet/cuesheet-editor-adjustments";
import type { CuesheetAdjustmentChanges } from "../cuesheet/cuesheet-text";

/** Preserve both authoring namespaces; publishing a recipe never grants a new target. */
export function bundleAdjustedUsage(
  publication: GraphicPublication,
  item: GraphicUsage,
  changes: CuesheetAdjustmentChanges,
) {
  validateGraphicUsage(publication, item);
  const source = publication.definition.editorSource;
  for (const [values, targets] of [
    [changes.overrides, publication.definition.exposedProperties],
    [
      changes.editorOverrides,
      publication.definition.editorExposedProperties ?? [],
    ],
  ] as const)
    for (const id of Object.keys(values ?? {})) {
      const target = targets.find((p) => p.id === id);
      if (!target) throw Error("공개하지 않은 속성은 보정할 수 없습니다.");
      const node = source?.document.elements.find(
        (n) => n.id === target.nodeId,
      );
      if (
        publication.elementMetadata.find((m) => m.nodeId === target.nodeId)
          ?.locked ||
        (source && node && staticEditorNodeLocked(source.document, node))
      )
        throw Error("잠긴 요소는 보정할 수 없습니다.");
    }
  const result = editorAdjustedUsage(item, changes);
  validateGraphicUsage(publication, result);
  return result;
}
