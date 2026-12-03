import { createFileRoute } from "@tanstack/react-router";
import { ConnectedLiveStudio } from "../live-studio/ConnectedLiveStudio";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/live-studio")({
  validateSearch: connectedSearch,
  component: ConnectedLiveStudio,
});
