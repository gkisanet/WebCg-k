import { createFileRoute } from "@tanstack/react-router";
import { connectedSearch } from "../shell/route-search";
import { ConnectedShowBuilder } from "../show-builder/ConnectedShowBuilder";

export const Route = createFileRoute("/show-builder")({
  validateSearch: connectedSearch,
  component: ConnectedShowBuilder,
});
