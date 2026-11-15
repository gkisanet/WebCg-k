import { createFileRoute } from "@tanstack/react-router";
import { Cuesheets } from "../shell/Pages";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/cuesheets")({
  validateSearch: connectedSearch,
  component: Cuesheets,
});
