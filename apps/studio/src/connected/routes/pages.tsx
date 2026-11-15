import { createFileRoute } from "@tanstack/react-router";
import { PageMap } from "../shell/NavigationPages";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/pages")({
  validateSearch: connectedSearch,
  component: PageMap,
});
