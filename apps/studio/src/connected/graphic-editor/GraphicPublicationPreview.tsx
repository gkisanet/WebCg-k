import type { GraphicPublication } from "@webcg/contracts";
import { useMemo } from "react";
import { UsagePreview } from "../../components/UsagePreview";
import { tr, useLocale } from "../../i18n";
import type { GraphicApi } from "../../services/api";
import { newUsage } from "../../services/usage";

/** Server-inspected candidate only. This view never writes or publishes it. */
export function GraphicPublicationPreview({
  api,
  candidate,
  onReady,
}: {
  api: GraphicApi;
  candidate: GraphicPublication;
  onReady?: (ready: boolean, error?: string) => void;
}) {
  useLocale();
  const blocks = useMemo(
    () => [
      {
        id: "publication-preview",
        usage: newUsage(
          "publication-preview",
          api.workspace,
          candidate,
          "publication-preview",
          candidate.metadata.title,
        ),
      },
    ],
    [api.workspace, candidate],
  );
  const publications = useMemo(
    () =>
      new Map([
        [
          `${candidate.definition.id}@${candidate.definition.revision}`,
          candidate,
        ],
      ]),
    [candidate],
  );
  return (
    <div
      className="graphic-artwork playout-preview-layer"
      style={{ position: "relative", width: "100%", aspectRatio: "16 / 9" }}
    >
      <UsagePreview
        api={api}
        blocks={blocks}
        publications={publications}
        label={tr("게시 준비 모션 미리보기")}
        onReady={onReady}
      />
    </div>
  );
}
