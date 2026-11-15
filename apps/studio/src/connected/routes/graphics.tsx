import { createFileRoute } from "@tanstack/react-router";
import { Graphics } from "../graphic-editor/Graphics";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/graphics")({
  validateSearch: connectedSearch,
  component: Graphics,
});
