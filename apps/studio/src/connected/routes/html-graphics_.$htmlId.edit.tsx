import { createFileRoute } from "@tanstack/react-router";
import { CatalogWorkspace } from "../library/Catalog";
import { connectedSearch } from "../shell/route-search";
export const Route = createFileRoute("/html-graphics_/$htmlId/edit")({
  validateSearch: connectedSearch,
  component: () => <CatalogWorkspace kind="html" />,
});
