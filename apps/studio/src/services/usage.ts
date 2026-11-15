import {
  type CuesheetSection,
  type GraphicDataAssets,
  type GraphicPublication,
  type GraphicUsage,
  materializeGraphicUsage,
  materializeNativeMotionUsage,
  type NativeMotionRenderInput,
  type RenderInput,
  RUNTIME_VERSION,
} from "@webcg/contracts";

export type ItemPreview =
  | {
      status: "ready";
      input: RenderInput;
      motionInput?: NativeMotionRenderInput;
    }
  | { status: "blocked"; reason: string };

/** Item previews go through the same materialization an on-air path would use, so an
 *  item that cannot be resolved says why instead of showing an approximation. */
export function itemPreview(
  publication: GraphicPublication,
  usage: GraphicUsage,
  dataAssets?: GraphicDataAssets,
): ItemPreview {
  const scene = publication.definition.base;
  try {
    const request = {
      schemaVersion: 1,
      publication,
      usage,
      dataAssets: dataAssets ?? {
        schemaVersion: 1,
        workspaceId: usage.workspaceId,
        assets: [],
        assetFamilies: [],
      },
      output: {
        width: scene.width,
        height: scene.height,
        imageQuality: publication.definition.editorSource?.document.motion
          ?.steps.length
          ? "strict"
          : "allow-upscale",
      },
      runtimeVersion: RUNTIME_VERSION,
      timeMs: 0,
    };
    if (publication.definition.editorSource?.document.motion?.steps.length) {
      const { input } = materializeNativeMotionUsage(request);
      return { status: "ready", input: input.input, motionInput: input };
    }
    const { input } = materializeGraphicUsage(request);
    return { status: "ready", input };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    return {
      status: "blocked",
      reason: message.startsWith("field_required")
        ? "필수 입력이 비어 있어 아직 그릴 수 없습니다."
        : message.startsWith("data_asset")
          ? "이 항목의 데이터 사진을 찾지 못했습니다."
          : "이 항목은 현재 값으로 미리보기를 만들 수 없습니다.",
    };
  }
}

/** A new item starts with no data: required values are filled in the editing screen. */ export function newUsage(
  cuesheetId: string,
  workspaceId: string,
  publication: GraphicPublication,
  id: string,
  title: string,
): GraphicUsage {
  return {
    schemaVersion: 1,
    workspaceId,
    cuesheetId,
    id,
    revision: 1,
    title,
    parentId: null,
    instance: {
      id,
      revision: 1,
      definitionRef: {
        id: publication.definition.id,
        revision: publication.definition.revision,
      },
      variantId: null,
      overrides: {},
    },
    data: { revision: 1, values: {} },
  };
}

/** A divider with a heading. It has no graphic, so nothing about it can be rendered. */
export function newSection(
  cuesheetId: string,
  workspaceId: string,
  id: string,
  title: string,
): CuesheetSection {
  return {
    schemaVersion: 1,
    kind: "section",
    workspaceId,
    cuesheetId,
    id,
    revision: 1,
    title,
    parentId: null,
  };
}
