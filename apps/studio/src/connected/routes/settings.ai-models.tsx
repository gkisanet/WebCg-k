import { createFileRoute } from "@tanstack/react-router";
import { ProductAiManagement } from "../ai/AiManagement";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/settings/ai-models")({
  validateSearch: connectedSearch,
  component: () => <ProductAiManagement id="ai-models" />,
});
