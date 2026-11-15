import { createRoot } from "react-dom/client";
import { HtmlGraphicPreview } from "../src/features/html-editor/HtmlGraphicPreview";
import type { HtmlDocument } from "../src/features/html-editor/html-graphic-document";
import "../src/features/html-editor/html-graphic-editor.css";

export function renderThumbnail(doc: HtmlDocument) {
  const mount = document.createElement("div");
  mount.style.cssText = "width:480px;height:270px";
  document.body.replaceChildren(mount);
  createRoot(mount).render(
    <HtmlGraphicPreview
      doc={doc}
      step={doc.steps[0]?.id ?? ""}
      compact
      guides={false}
    />,
  );
}
