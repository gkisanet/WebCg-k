import { createFileRoute } from "@tanstack/react-router";
import { Bundles } from "../bundles/Bundles";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/bundles")({
  validateSearch: connectedSearch,
  component: Bundles,
});
