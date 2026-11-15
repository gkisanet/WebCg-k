// Adapted from Shadcn Treeview (MIT), Copyright (c) 2026 Achromatic Labs.
// https://shadcn-treeview.achromatic.dev/registry/tree-view.json
// Local adaptation: row content slots, scoped styling, no inline rename form.
import {
  type ComponentPropsWithoutRef,
  forwardRef,
  type HTMLAttributes,
} from "react";
import TreeViewPrimitive from "react-accessible-treeview";
import { cn } from "../../lib/utils";

export type TreeViewProps = ComponentPropsWithoutRef<typeof TreeViewPrimitive>;
export const TreeView = forwardRef<
  HTMLUListElement,
  TreeViewProps & Pick<HTMLAttributes<HTMLUListElement>, "onKeyDownCapture">
>(function TreeView(props, ref) {
  return <TreeViewPrimitive {...props} ref={ref} />;
});
export const TreeViewItem = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<"div"> & {
    level: number;
    isSelected?: boolean;
    isBranch?: boolean;
  }
>(function TreeViewItem(
  { level, isSelected, isBranch, className, style, ...props },
  ref,
) {
  return (
    <div
      ref={ref}
      data-slot="tree-view-item"
      data-treeview-level={level}
      data-treeview-is-branch={isBranch}
      data-selected={isSelected}
      className={cn(
        "relative flex min-w-0 items-center text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      style={{ paddingInlineStart: 8 + Math.min(level - 1, 8) * 22, ...style }}
      {...props}
    />
  );
});
export type { INode, INodeRendererProps } from "react-accessible-treeview";
export { flattenTree } from "react-accessible-treeview";
