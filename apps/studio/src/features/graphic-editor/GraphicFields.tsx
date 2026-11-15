import type { ComponentProps } from "react";
import { GraphicImageDialog } from "./GraphicDialogs";
import { GraphicInputFormView } from "./GraphicFieldControls";

export { GraphicFieldSettings } from "./GraphicFieldControls";

export function GraphicInputForm(
  props: Omit<ComponentProps<typeof GraphicInputFormView>, "ImageDialog">,
) {
  return <GraphicInputFormView {...props} ImageDialog={GraphicImageDialog} />;
}
