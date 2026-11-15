import { type PlayoutPresence, playoutPresenceSchema } from "@webcg/contracts";
import { useEffect, useRef, useState } from "react";
import type { GraphicApi } from "../../services/api";

export type ProjectPresence = {
  participants: PlayoutPresence["participants"];
  status: "loading" | "connected" | "error";
};

/** Project participation is independent of output mode, eligibility and PGM ownership. */
export function usePlayoutPresence(
  api: GraphicApi,
  projectId: string | undefined,
  controllerId: string,
) {
  const [state, setState] = useState<ProjectPresence>({
    participants: [],
    status: "loading",
  });
  const allowed = api.allowed("draft.read");
  const requests = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    setState({ participants: [], status: "loading" });
    if (!projectId || !allowed) return;
    const path = `/playout-projects/${encodeURIComponent(projectId)}/presence`;
    let disposed = false;
    let pending: Promise<void> | null = null;
    // Serialize effect restarts too: StrictMode/token refresh must not let an old
    // leave arrive after the next effect has joined the same window.
    const send = (present: boolean) => {
      const request = requests.current.then(() =>
        api.json(path, "POST", { controllerId, present }),
      );
      requests.current = request.catch(() => {});
      return request;
    };
    const refresh = () => {
      if (disposed || pending) return;
      pending = send(true)
        .then((value) => {
          const data = playoutPresenceSchema.parse(value);
          if (!disposed)
            setState({ participants: data.participants, status: "connected" });
        })
        .catch(() => {
          if (!disposed) setState({ participants: [], status: "error" });
        })
        .finally(() => {
          pending = null;
        });
    };
    refresh();
    const timer = window.setInterval(refresh, 10_000);
    window.addEventListener("focus", refresh);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      void send(false).catch(() => {});
    };
  }, [api, projectId, controllerId, allowed]);
  return state;
}
