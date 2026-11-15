import { createFileRoute } from "@tanstack/react-router";
import { Programs } from "../program/Programs";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/programs")({
  validateSearch: connectedSearch,
  component: Programs,
});
