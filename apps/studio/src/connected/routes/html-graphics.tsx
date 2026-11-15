import { createFileRoute } from "@tanstack/react-router";
import { CatalogCollection } from "../library/Catalog";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/html-graphics")({
  validateSearch: connectedSearch,
  component: () => <CatalogCollection kind="html" />,
});
