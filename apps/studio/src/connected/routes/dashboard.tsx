import { createFileRoute } from "@tanstack/react-router";
import { Dashboard } from "../shell/Pages";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/dashboard")({
  validateSearch: connectedSearch,
  component: Dashboard,
});
