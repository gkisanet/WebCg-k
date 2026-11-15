import { createFileRoute } from "@tanstack/react-router";
import { ConnectedCommunicationPage } from "../communication/HandoffInbox";
import { connectedSearch } from "../shell/route-search";

export const Route = createFileRoute("/communication")({
  validateSearch: connectedSearch,
  component: ConnectedCommunicationPage,
});
