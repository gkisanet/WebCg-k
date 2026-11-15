import type { GraphicDocument, GraphicElement } from "./graphic-document";

/** One allocation scope reserves names for every layer, including retained compound sources. */
export function graphicNameAllocator(
  doc: Pick<GraphicDocument, "elements" | "groups">,
) {
  const used = new Set(doc.groups.map((group) => group.name));
  const pending = [...doc.elements];
  const visited = new Set<GraphicElement>();
  while (pending.length) {
    const node = pending.pop();
    if (!node || visited.has(node)) continue;
    visited.add(node);
    used.add(node.name);
    for (const source of node.compound?.sources ?? [])
      pending.push(source.node);
  }
  return (base: string) => {
    const stem = Array.from(base.trim() || "요소")
      .slice(0, 140)
      .join("");
    const prefix = `${stem} `;
    let index = 1;
    for (const name of used) {
      if (!name.startsWith(prefix)) continue;
      const suffix = name.slice(prefix.length);
      const number = Number(suffix);
      if (
        /^[1-9]\d*$/.test(suffix) &&
        Number.isSafeInteger(number) &&
        number < Number.MAX_SAFE_INTEGER
      )
        index = Math.max(index, number + 1);
    }
    let name = `${prefix}${index}`;
    while (used.has(name)) {
      index = index < Number.MAX_SAFE_INTEGER ? index + 1 : 1;
      name = `${prefix}${index}`;
    }
    used.add(name);
    return name;
  };
}

export const nextGraphicName = (
  doc: Pick<GraphicDocument, "elements" | "groups">,
  base: string,
) => graphicNameAllocator(doc)(base);

export function graphicCopyName(
  allocate: (base: string) => string,
  name: string,
) {
  const stem = Array.from(name.replace(/(?: 복사(?: [1-9]\d*)?)+$/, ""))
    .slice(0, 136)
    .join("");
  return allocate(`${stem} 복사`);
}
