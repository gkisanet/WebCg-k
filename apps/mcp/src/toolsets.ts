import { z } from "zod";

export const toolsetSchema = z.enum(["read", "basic", "full"]);
export type Toolset = z.infer<typeof toolsetSchema>;

const readTools = [
  "webcg_get_context",
  "webcg_list_grids",
  "webcg_get_grid_context",
  "webcg_list_graphics",
  "webcg_get_graphic_contract",
] as const;
const basicTools = [
  "webcg_get_context",
  "webcg_list_grids",
  "webcg_get_grid_context",
  "webcg_start_graphics_workflow",
  "webcg_get_workflow_status",
  "webcg_stop_workflow",
] as const;

/** Controls discovery and execution; API permissions still authorize every action. */
export function includesTool(toolset: Toolset, name: string): boolean {
  return (
    toolset === "full" ||
    (toolset === "read" ? readTools : basicTools).some((tool) => tool === name)
  );
}
