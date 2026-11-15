import { usePrograms } from "../program/program-data";
import { HtmlGridDialogSurface } from "./HtmlGridDialogSurface";
import type { HtmlLayout } from "./html-graphic-document";

export { HtmlGridDialogSurface } from "./HtmlGridDialogSurface";

export function HtmlGridDialog({
  current,
  close,
  apply,
}: {
  current: HtmlLayout;
  close: () => void;
  apply: (layout: HtmlLayout) => void;
}) {
  const { data } = usePrograms();
  return (
    <HtmlGridDialogSurface
      current={current}
      close={close}
      apply={apply}
      grids={data.grids}
    />
  );
}
