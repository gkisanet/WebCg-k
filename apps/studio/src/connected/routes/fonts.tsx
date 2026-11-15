import { createFileRoute } from "@tanstack/react-router";
import { Fonts } from "../assets/Fonts";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/fonts")({
  validateSearch: connectedSearch,
  component: Fonts,
});
