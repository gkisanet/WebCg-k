import { createFileRoute } from "@tanstack/react-router";
import { Assets } from "../library/Assets";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/assets")({
  validateSearch: connectedSearch,
  component: Assets,
});
