import { z } from "zod";
import { type AffineTransform, affineIdentity, multiplyAffine } from "./affine";
import {
  MAX_SCENE_NODES,
  type SceneDocument,
  type SceneElement,
} from "./scene";
import type { MotionFrame, MotionPose } from "./static-motion";
import { canonicalJson, id } from "./values";

/** Sampled offsets include the entrance/exit preset's extra 120px and 0.8 scale. */
export const sceneMotionPoseSchema = z.strictObject({
  x: z.number().finite().min(-7800).max(7800),
  y: z.number().finite().min(-7800).max(7800),
  scale: z.number().finite().min(0.008).max(4),
  rotation: z.number().finite().min(-720).max(720),
  opacity: z.number().finite().min(0).max(1),
  visible: z.boolean(),
});
export const sceneMotionFrameSchema = z
  .record(id, sceneMotionPoseSchema)
  .refine(
    (frame) => Object.keys(frame).length <= MAX_SCENE_NODES,
    "모션 프레임 요소 한도를 넘었습니다.",
  );

/** Transient solved geometry only; never serialize this as an authored document. */
export function projectSceneMotionFrame(
  document: SceneDocument,
  value: unknown,
  backgroundValue?: unknown,
): { document: SceneDocument; frame: MotionFrame; background?: MotionPose } {
  const frame = sceneMotionFrameSchema.parse(value);
  const background =
    backgroundValue === undefined
      ? undefined
      : sceneMotionPoseSchema.parse(backgroundValue);
  const visited = new Set<string>();
  const visit = (node: SceneElement): SceneElement => {
    if (node.type === "group")
      return { ...node, children: node.children.map(visit) };
    if (!Object.hasOwn(frame, node.id))
      throw new Error(`motion_frame_target_missing: ${node.id}`);
    const sample = frame[node.id];
    if (!sample) throw new Error(`motion_frame_target_missing: ${node.id}`);
    visited.add(node.id);
    const x = node.x + sample.x;
    const y = node.y + sample.y;
    const cx = x + node.origin.x * node.width;
    const cy = y + node.origin.y * node.height;
    // Uniform scale about the SAME origin as rotation, before the saved parent
    // affine/group transforms. Width/font/crop/layout remain at authored units.
    const scale = sample.scale;
    return {
      ...node,
      x,
      y,
      rotationDeg: node.rotationDeg + sample.rotation,
      opacity: sample.visible ? node.opacity * sample.opacity : 0,
      affineTransform: multiplyAffine(node.affineTransform ?? affineIdentity, [
        scale,
        0,
        0,
        scale,
        cx * (1 - scale),
        cy * (1 - scale),
      ]),
    };
  };
  const elements = document.elements.map(visit);
  for (const target of Object.keys(frame))
    if (!visited.has(target))
      throw new Error(`motion_frame_target_unknown: ${target}`);
  return { document: { ...document, elements }, frame, background };
}

/** The sampled frame and prepared input are both required for capture identity. */
export const sceneMotionFrameKey = (
  baseKey: string,
  frame: MotionFrame,
  background?: MotionPose,
) =>
  canonicalJson({
    baseKey,
    motionFrame: frame,
    ...(background ? { motionBackground: background } : {}),
  });

/** Transient background ink uses the same centered transform in draw and buffer planning. */
export function motionBackgroundMatrix(
  width: number,
  height: number,
  pose: MotionPose,
): AffineTransform {
  const angle = (pose.rotation * Math.PI) / 180;
  const a = Math.cos(angle) * pose.scale,
    b = Math.sin(angle) * pose.scale;
  const cx = width / 2,
    cy = height / 2;
  return [
    a,
    b,
    -b,
    a,
    pose.x + cx - a * cx + b * cy,
    pose.y + cy - b * cx - a * cy,
  ];
}
