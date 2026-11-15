import { createFileRoute } from "@tanstack/react-router";
import { PreferencesPage } from "../shell/NavigationPages";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/preferences")({
  validateSearch: connectedSearch,
  component: PreferencesPage,
});
