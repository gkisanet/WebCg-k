import { aiSettingsEnvelopeSchema } from "@webcg/contracts";
import { useMemo } from "react";
import {
  type AiManagementConnection,
  AiManagementSurface,
} from "../../features/ai/AiManagementSurface";
import { messageFor } from "../../services/api";
import { pageById } from "../../shell/navigation-catalog";
import { useWorkspaceApi } from "../context";
import { saveAiSettings } from "./ai-settings-client";

export function ProductAiManagement({
  id,
}: {
  id: "ai-settings" | "ai-models" | "api-keys";
}) {
  const api = useWorkspaceApi();
  const connection = useMemo<AiManagementConnection>(
    () => ({
      actorId: api.owner,
      workspace: {
        id: api.workspace,
        name:
          api.session
            .snapshot()
            .access?.workspaces.find((w) => w.id === api.workspace)?.name ??
          api.workspace,
      },
      persistent: true,
      read: async (signal) => {
        try {
          return aiSettingsEnvelopeSchema.parse(
            await api.request("/ai/settings", { signal }),
          );
        } catch (error) {
          if (signal?.aborted) throw error;
          throw Error(messageFor(error));
        }
      },
      change: (revision, command) => saveAiSettings(api, revision, command),
    }),
    [api],
  );
  return (
    <AiManagementSurface
      key={`${api.owner}:${api.workspace}:${id}`}
      page={pageById(id)}
      connection={connection}
    />
  );
}
