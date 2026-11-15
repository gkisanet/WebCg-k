import { createFileRoute } from "@tanstack/react-router";
import { CatalogWorkspace } from "../library/Catalog";
import { connectedSearch } from "../shell/route-search";
export const Route = createFileRoute("/grids_/$gridId/edit")({
  validateSearch: connectedSearch,
  component: () => <CatalogWorkspace kind="grid" />,
});
