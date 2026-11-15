import {
  buildHtmlRuntime as build,
  htmlBuildSignature as signature,
} from "@webcg/scene/html-runtime";
import { gridLayout } from "../grid/grid-model";
import type { HtmlDocument } from "./html-graphic-document";

export * from "@webcg/scene/html-runtime";

/** Reference drafts may still contain the old split-tree. Product storage and
 * both runtimes use the canonical free-layout cells, without editor dependencies. */
function canonicalDocument(doc: HtmlDocument) {
  return {
    ...doc,
    layout: {
      ...doc.layout,
      grid: {
        ...doc.layout.grid,
        root: {
          kind: "layout" as const,
          cells: gridLayout(doc.layout.grid.root).areas.map((area) => ({
            kind: "area" as const,
            id: area.node.id,
            name: area.node.name,
            x: area.x,
            y: area.y,
            width: area.width,
            height: area.height,
          })),
        },
      },
    },
  };
}
export function buildHtmlRuntime(
  doc: HtmlDocument,
  options?: Parameters<typeof build>[1],
) {
  return build(canonicalDocument(doc), options);
}
export function htmlBuildSignature(doc: HtmlDocument) {
  return signature(canonicalDocument(doc));
}
