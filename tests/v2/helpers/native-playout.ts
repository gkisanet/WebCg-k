import {
  type GraphicUsage,
  isCuesheetGraphic,
  isHtmlPlayoutInput,
  isNativeMotionPlayoutInput,
  type PlayoutUsage,
} from "@webcg/contracts";

/** Assert the fixture is native while preserving identity for mutation/corruption checks. */
export function nativePlayoutUsage(
  usage: PlayoutUsage | undefined,
): GraphicUsage {
  if (!usage || !isCuesheetGraphic(usage))
    throw new Error("Expected a native fixture usage");
  return usage;
}

/** Native fixture assumptions are explicit; preserve the original object for corruption checks. */
export function nativePlayoutInput(
  input: import("@webcg/contracts").PlayoutRenderInput | undefined,
): import("@webcg/contracts").RenderInput {
  if (!input || isHtmlPlayoutInput(input) || isNativeMotionPlayoutInput(input))
    throw new Error("native_playout_fixture_required");
  return input;
}
