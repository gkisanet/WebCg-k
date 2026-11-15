import { findElement, type GraphicRenderRequest } from "@webcg/contracts";
import { acceptanceFixture } from "./acceptance";
import { graphicFixture } from "./graphics";

export type UpdateScenario = "fixed" | "name" | "photo";
export function reuseInput(scenario: UpdateScenario = "photo") {
  const input = acceptanceFixture();
  if (scenario === "photo") {
    const family = structuredClone(input.document.assetFamilies[0]);
    if (!family) throw new Error("photo family missing");
    family.id = "alternate-photo";
    family.compositionId = "alternate-quadrants";
    for (const variant of family.variants) {
      variant.asset.id = `alternate-${variant.id}`;
      variant.compositionId = family.compositionId;
      variant.sha256 =
        variant.id === "hd"
          ? "bb7d73f44ef71493e77554ad029b88387e5d55cde6ec2e3704fb3ca5d16a12ed"
          : "c980e4ed9c51550600ef14d781f3e17881af41ffb2061e80e661c18c98dd5e8b";
      input.document.assets.push({
        ...variant.asset,
        url: `/alternate-${variant.id}.png`,
      });
    }
    input.document.assetFamilies.push(family);
  }
  return input;
}

/** Instance integration uses the same effects scene as the raw-input benchmark. */
export function reuseGraphic(): GraphicRenderRequest {
  const input = reuseInput();
  const request = graphicFixture();
  const alternate = structuredClone(input.document);
  const title = findElement(alternate.elements, "title");
  if (!title) throw new Error("title missing");
  title.x += 180;
  request.definition.base = input.document;
  request.definition.variants = [
    { id: "alternate", label: "대체 구도", document: alternate },
  ];
  return {
    ...request,
    data: input.data,
    output: input.output,
    runtimeVersion: input.runtimeVersion,
  };
}
