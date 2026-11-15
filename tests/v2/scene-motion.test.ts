import {
  canonicalJson,
  compileStaticEditor,
  initialMotionFrame,
  projectSceneMotionFrame,
  restPose,
  type SceneElement,
  sceneMotionFrameKey,
} from "@webcg/contracts";
import { localMatrix, transformPoint } from "@webcg/scene";
import { expect, it } from "vitest";
import { staticEditorFixture } from "./fixtures/static-editor";

function fixture() {
  const f = staticEditorFixture();
  const document = compileStaticEditor(f.source, f.draft.scene);
  return { ...f, document, frame: initialMotionFrame(f.source.document) };
}
function leaf(nodes: SceneElement[], id: string): SceneElement {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.type === "group") {
      try {
        return leaf(node.children, id);
      } catch {
        /* next sibling */
      }
    }
  }
  throw Error(`missing fixture node ${id}`);
}

it("applies motion around the authored origin before parent affine, preserving text/crop/layout and source", () => {
  const f = fixture();
  const node = leaf(f.document.elements, "name");
  node.affineTransform = [1.5, 0.2, -0.3, 0.8, 70, -40];
  const before = canonicalJson(f.document);
  f.frame.name = {
    ...restPose,
    x: 120,
    y: -15,
    scale: 1.1,
    rotation: 10,
    opacity: 0.85,
  };
  const projected = projectSceneMotionFrame(f.document, f.frame);
  const moved = leaf(projected.document.elements, "name");
  const angle = ((node.rotationDeg + 10) * Math.PI) / 180;
  for (const point of [
    { x: 0, y: 0 },
    { x: node.width, y: node.height },
  ]) {
    const dx = (point.x - node.width * node.origin.x) * 1.1;
    const dy = (point.y - node.height * node.origin.y) * 1.1;
    const x =
      node.x +
      120 +
      node.width * node.origin.x +
      Math.cos(angle) * dx -
      Math.sin(angle) * dy;
    const y =
      node.y -
      15 +
      node.height * node.origin.y +
      Math.sin(angle) * dx +
      Math.cos(angle) * dy;
    const actual = transformPoint(point, localMatrix(moved));
    expect(actual.x).toBeCloseTo(1.5 * x - 0.3 * y + 70, 8);
    expect(actual.y).toBeCloseTo(0.2 * x + 0.8 * y - 40, 8);
  }
  expect(moved.opacity).toBeCloseTo(node.opacity * 0.85);
  expect({
    ...moved,
    x: node.x,
    y: node.y,
    rotationDeg: node.rotationDeg,
    opacity: node.opacity,
    affineTransform: node.affineTransform,
  }).toEqual(node);
  expect(canonicalJson(f.document)).toBe(before);
});

it("keeps group isolation/hidden alpha and produces an independent frame snapshot", () => {
  const f = fixture();
  const group: SceneElement = {
    ...leaf(f.document.elements, "name"),
    type: "group",
    id: "hidden-parent",
    opacity: 0,
    children: f.document.elements,
    background: null,
    layout: null,
  };
  f.document.elements = [group];
  f.frame.name = { ...restPose, scale: 2, visible: false };
  const projected = projectSceneMotionFrame(f.document, f.frame);
  expect(projected.document.elements[0]?.opacity).toBe(0);
  expect(leaf(projected.document.elements, "name").opacity).toBe(0);
  f.frame.name.opacity = 0.3;
  expect(projected.frame.name?.opacity).toBe(1);
});

it("rejects missing/foreign/group targets and invalid frame values", () => {
  const f = fixture();
  const missing = { ...f.frame };
  delete missing.name;
  expect(() => projectSceneMotionFrame(f.document, missing)).toThrow(
    /target_missing/,
  );
  expect(() =>
    projectSceneMotionFrame(f.document, { ...f.frame, foreign: restPose }),
  ).toThrow(/target_unknown/);
  for (const patch of [
    { scale: 0 },
    { scale: 5 },
    { x: Infinity },
    { opacity: -1 },
    { visible: 1 },
    { extra: true },
  ])
    expect(() =>
      projectSceneMotionFrame(f.document, {
        ...f.frame,
        name: { ...restPose, ...patch },
      }),
    ).toThrow();
});

it("frame identity includes both base input and exact pose independent of record order", () => {
  const f = fixture();
  const key = sceneMotionFrameKey("base-r1", f.frame);
  expect(
    sceneMotionFrameKey(
      "base-r1",
      Object.fromEntries(Object.entries(f.frame).reverse()),
    ),
  ).toBe(key);
  expect(sceneMotionFrameKey("base-r2", f.frame)).not.toBe(key);
  expect(
    sceneMotionFrameKey("base-r1", { ...f.frame, name: { ...restPose, x: 1 } }),
  ).not.toBe(key);
});
