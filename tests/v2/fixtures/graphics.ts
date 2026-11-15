import { findElement, type GraphicRenderRequest } from "@webcg/contracts";
import { studioMediaFixture } from "./studio-media";

/** Whole-document reuse only; all media is the existing local synthetic fixture. */
export function graphicFixture(): GraphicRenderRequest {
  const input = studioMediaFixture();
  const alternate = structuredClone(input.document);
  const title = findElement(alternate.elements, "title");
  if (title?.type !== "text") throw new Error("title missing");
  title.x = 180;
  title.fontSize = 52;
  return {
    definition: {
      schemaVersion: 1,
      id: "lower-third",
      revision: 1,
      base: input.document,
      variants: [{ id: "alternate", label: "대체 구도", document: alternate }],
      exposedProperties: [
        { id: "visibility", nodeId: "media-group", property: "opacity" },
        { id: "title-color", nodeId: "title", property: "color" },
        { id: "title-size", nodeId: "title", property: "fontSize" },
        { id: "photo-fit", nodeId: "photo", property: "fit" },
        { id: "photo-crop", nodeId: "photo", property: "crop" },
      ],
    },
    instance: {
      id: "instance-a",
      revision: 1,
      definitionRef: { id: "lower-third", revision: 1 },
      variantId: null,
      overrides: {},
    },
    data: input.data,
    output: input.output,
    runtimeVersion: input.runtimeVersion,
    timeMs: input.timeMs,
  };
}

export function graphicPair(): GraphicRenderRequest[] {
  const a = graphicFixture();
  a.data.values["title-field"] = "인스턴스 A · 첫 번째 이름";
  const b = structuredClone(a);
  b.instance.id = "instance-b";
  b.data.values["title-field"] = "인스턴스 B · 두 번째 이름";
  return [a, b];
}

export function graphicRevisionFixture() {
  const definition = graphicFixture().definition;
  definition.revision = 2;
  for (const document of [
    definition.base,
    ...definition.variants.map((v) => v.document),
  ]) {
    document.revision++;
    const title = findElement(document.elements, "title");
    if (title?.type === "text") title.x += 80;
  }
  return definition;
}
