import { createFileRoute } from "@tanstack/react-router";
import { OutputClients } from "../playout/OutputClients";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/settings/devices")({
  validateSearch: connectedSearch,
  component: OutputClients,
});
