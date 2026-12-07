import { useNavigate } from "@tanstack/react-router";
import { buildPromotedAssetId } from "@webcg/contracts";
import { tr, useLocale } from "../../i18n";
import { allowed, pageById } from "../../model";
import { Missing } from "../../shell/Pages";
import { useMock } from "../../state";
import type { CompiledShowPackagePlan } from "./compile-show-package";
import {
  type BuiltPackageAsset,
  type BuiltShowPackageResult,
  ShowBuilderSurface,
} from "./ShowBuilderSurface";

export function ReferenceShowBuilder() {
  useLocale();
  const navigate = useNavigate();
  const { person } = useMock();
  const page = pageById("show-builder");

  if (page && !allowed(page, person)) {
    return <Missing denied />;
  }

  const handleBuildReferencePackage = async (
    plan: CompiledShowPackagePlan,
  ): Promise<BuiltShowPackageResult> => {
    // Reference(데모) 모드에서는 계약 검증이 끝난 컴파일 계획을 즉시 미리보기 결과로 반환합니다.
    const assets: BuiltPackageAsset[] = [
      ...plan.roleMasters.map((master) => ({
        id: master.assetId,
        title: master.title,
        kind: master.targetKind,
        roleOrPlugin: master.role,
      })),
      ...plan.pluginMasters.map((plugin) => ({
        id: plugin.assetId,
        title: plugin.title,
        kind: "html" as const,
        roleOrPlugin: plugin.pluginId,
      })),
    ];
    return {
      showTitle: plan.showTitle,
      cueCount: plan.totalCueCount,
      assets,
      warnings: [
        tr(
          "미리보기 모드에서는 서버 DB에 쓰지 않고 역할 마스터·레이아웃 컴파일 결과만 검증합니다. Connected Studio에서 실행하면 실제 그래픽·큐시트·송출 프로젝트가 자동 생성됩니다.",
        ),
      ],
      mode: "reference",
    };
  };

  const handlePromoteReference = async (asset: BuiltPackageAsset) =>
    buildPromotedAssetId(asset.id, "lib");

  return (
    <ShowBuilderSurface
      mode="reference"
      parents={[
        {
          label: tr("대시보드"),
          to: "/dashboard/",
          ariaLabel: tr("대시보드로 돌아가기"),
        },
      ]}
      onBuildPackage={handleBuildReferencePackage}
      onPromoteAsset={handlePromoteReference}
      onOpenHref={(href) => {
        void navigate({ to: href as never });
      }}
    />
  );
}
