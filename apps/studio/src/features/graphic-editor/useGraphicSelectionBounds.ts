import {
  type RefObject,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { fontRevision, subscribeFonts } from "../assets/font-loader";
import type { GraphicDocument } from "./graphic-document";
import {
  type GraphicSelectionBox,
  graphicSelectionBox,
} from "./graphic-selection";

const serverSnapshot = () => 0;

export function useGraphicSelectionBounds(
  doc: GraphicDocument,
  board: RefObject<HTMLDivElement | null>,
) {
  const revision = useSyncExternalStore(
    subscribeFonts,
    fontRevision,
    serverSnapshot,
  );
  const [boxes, setBoxes] = useState(new Map<string, GraphicSelectionBox>());
  useLayoutEffect(() => {
    // Measure after the artwork commits, including a newly loaded font face.
    void revision;
    const artwork = board.current?.querySelector("svg");
    const elements = new Map(
      Array.from(
        artwork?.querySelectorAll<SVGGElement>("[data-element-id]") ?? [],
        (element) => [element.getAttribute("data-element-id"), element],
      ),
    );
    const next = new Map<string, GraphicSelectionBox>();
    for (const node of doc.elements) {
      if (node.type !== "text" || node.hidden) continue;
      const content = elements
        .get(node.id)
        ?.querySelector<SVGGElement>("[data-graphic-effects]");
      next.set(node.id, graphicSelectionBox(node, content?.getBBox()));
    }
    setBoxes((previous) =>
      previous.size === next.size &&
      [...next].every(([id, box]) => {
        const before = previous.get(id);
        return (
          before?.x === box.x &&
          before.y === box.y &&
          before.width === box.width &&
          before.height === box.height
        );
      })
        ? previous
        : next,
    );
  }, [doc, board, revision]);
  return boxes;
}
