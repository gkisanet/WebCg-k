import { createFileRoute } from "@tanstack/react-router";
import { GraphicWorkspace } from "../graphic-editor/GraphicWorkspace";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/graphics_/$graphicId/edit")({
  validateSearch: connectedSearch,
  component: GraphicWorkspace,
});
