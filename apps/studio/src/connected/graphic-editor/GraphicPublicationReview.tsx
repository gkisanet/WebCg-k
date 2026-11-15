import { tr, useLocale } from "../../i18n";
import type { PublicationPreparation } from "../../services/api";

/** User-approved disclosure inside the existing publication dialog. */
export function GraphicPublicationReview({
  preparation,
  loading,
  error,
  privateSource = true,
}: {
  preparation: PublicationPreparation | null;
  loading: boolean;
  error: string;
  privateSource?: boolean;
}) {
  useLocale();
  return (
    <section
      className="graphic-publication-review"
      aria-label={tr("게시 공유 범위")}
    >
      <p>
        {privateSource
          ? tr(
              "개인 원본은 비공개로 유지됩니다. 이 게시본과 아래 폰트·사진은 워크스페이스에서 사용할 수 있습니다.",
            )
          : tr(
              "저장한 원본의 모션과 포함 자산을 확인합니다. 이 게시본은 워크스페이스에서 사용할 수 있습니다.",
            )}
      </p>
      {loading && (
        <p role="status">{tr("게시 내용과 포함 자산을 확인하고 있습니다.")}</p>
      )}
      {error && <p role="alert">{tr(error)}</p>}
      {preparation &&
        (preparation.assets.length ? (
          <ul>
            {preparation.assets.map((asset) => (
              <li key={JSON.stringify([asset.id, asset.revision])}>
                {asset.kind === "font" ? tr("폰트") : tr("사진")} · {asset.name}{" "}
                · r{asset.revision} ·{" "}
                {asset.workspaceUsable
                  ? tr("이미 팀에서 사용 가능")
                  : tr("게시 후 팀에서 사용 가능")}
              </li>
            ))}
          </ul>
        ) : (
          <p>{tr("포함된 폰트·사진이 없습니다.")}</p>
        ))}
    </section>
  );
}
