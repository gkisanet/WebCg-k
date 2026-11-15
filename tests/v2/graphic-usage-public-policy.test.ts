import { describe, expect, it } from "vitest";
import { createGraphicDocument } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import { propertyAllowed } from "../../apps/studio/src/features/graphic-editor/graphic-usage";
import { people } from "../../apps/studio/src/model";

describe("item correction publication boundary", () => {
  for (const person of people.filter((p) =>
    p.roles.some((role) =>
      ["design", "admin", "production", "editorial"].includes(role),
    ),
  )) {
    it(`${person.id} requires public properties even with design or administration access`, () => {
      const doc = createGraphicDocument("person");
      const node = doc.elements.find((n) => n.type === "text");
      if (!node) throw Error("missing text fixture");
      node.exposed = ["fontSize"];
      expect(propertyAllowed(person, doc, node.id, "fontSize")).toBe(true);
      expect(propertyAllowed(person, doc, node.id, "x")).toBe(false);
      expect(propertyAllowed(person, doc, node.id, "fill")).toBe(false);
      node.locked = true;
      expect(propertyAllowed(person, doc, node.id, "fontSize")).toBe(false);
      node.locked = false;
      node.groupId = "child";
      doc.groups = [
        { id: "parent", name: "상위 잠금", locked: true },
        { id: "child", name: "하위", groupId: "parent" },
      ];
      expect(propertyAllowed(person, doc, node.id, "fontSize")).toBe(false);
    });
  }
});
