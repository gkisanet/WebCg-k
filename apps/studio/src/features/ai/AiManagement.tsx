import { useMemo as ReactUseMemo } from "react";
import type { PageDef } from "../../shell/navigation-catalog";
import { useMock } from "../../state";
import { AiManagementSurface } from "./AiManagementSurface";
import { AiUsageHistory } from "./AiUsageHistory";
import type { AiCommand } from "./ai-management";

export function AiManagement({ page }: { page: PageDef }) {
  const { person, workspace } = useMock();
  const connection = ReactUseMemo(() => {
    const headers = () => ({
      "X-WebCG-HTML-AI": "1",
      "X-WebCG-Workspace": workspace.id,
      "X-WebCG-Person": person.id,
    });
    const read = async (signal?: AbortSignal) => {
      const response = await fetch("/api/ai-admin/state", {
        headers: headers(),
        signal,
      });
      const result = await response.json();
      if (!response.ok)
        throw Error(result.error || "설정을 불러오지 못했습니다.");
      return result;
    };
    return {
      workspace,
      actorId: person.id,
      read,
      usage: <AiUsageHistory />,
      change: async (revision: number, command: AiCommand, token: string) => {
        const response = await fetch("/api/ai-admin/command", {
          method: "POST",
          headers: {
            ...headers(),
            "Content-Type": "application/json",
            "X-WebCG-AI-Token": token,
          },
          body: JSON.stringify({ revision, command }),
        });
        const result = await response.json();
        if (!response.ok)
          throw Error(result.error || "설정을 저장하지 못했습니다.");
        return result;
      },
    };
  }, [workspace, person.id]);
  return (
    <AiManagementSurface
      key={`${workspace.id}:${person.id}`}
      page={page}
      connection={connection}
    />
  );
}
