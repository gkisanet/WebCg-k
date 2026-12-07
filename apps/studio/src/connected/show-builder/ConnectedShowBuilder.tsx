import { useNavigate } from "@tanstack/react-router";
import {
  buildPromotedAssetId,
  buildShowPackageAssetId,
  type CatalogRecord,
  type CuesheetItem,
  type GraphicPublication,
  type HtmlGraphicPublication,
  htmlValidationResultSchema,
  parseGraphicDraft,
  type ShowRoleKey,
} from "@webcg/contracts";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { HtmlDocument } from "../../features/html-editor/html-graphic-document";
import type { CompiledShowPackagePlan } from "../../features/show-builder/compile-show-package";
import {
  type BuiltPackageAsset,
  type BuiltShowPackageResult,
  ShowBuilderSurface,
} from "../../features/show-builder/ShowBuilderSurface";
import { tr, useLocale } from "../../i18n";
import {
  type CuesheetRecord,
  type DraftRecord,
  type GraphicApi,
  messageFor,
  type Program,
} from "../../services/api";
import { useWorkspaceApi } from "../context";
import {
  emptyStaticEditorDraft,
  StaticEditorResources,
} from "../graphic-editor/static-editor-save";
import { canonicalHtml } from "../library/Catalog";
import { libraryPages } from "../library/library-api";

type PublishedRoleBinding =
  | {
      kind: "native";
      draftId: string;
      graphicId: string;
      publicationRevision: number;
      title: string;
      fieldIds: string[];
    }
  | {
      kind: "html";
      htmlId: string;
      publicationRevision: number;
      title: string;
      stepId: string;
    };

/**
 * 1단계: HTML 그래픽을 showpkg- 접두사로 저장하고 실행 검증(validation) 후 게시(publication)합니다.
 */
async function saveAndPublishHtmlAsset(
  api: GraphicApi,
  input: {
    id: string;
    title: string;
    programId: string | null;
    document: HtmlDocument;
  },
): Promise<{ record: CatalogRecord; publication: HtmlGraphicPublication }> {
  const canonical = canonicalHtml(input.document);
  const record = await api.json<CatalogRecord>(
    "/catalog/html",
    "POST",
    {
      id: input.id,
      scope: "private",
      value: {
        kind: "html",
        title: input.title.slice(0, 160),
        description: "AI Show Builder 자동 생성 패키지 자산",
        width: 1920,
        height: 1080,
        programId: input.programId,
        html: "",
        document: canonical,
      },
    },
    crypto.randomUUID(),
  );

  const requestId = crypto.randomUUID();
  let validation = htmlValidationResultSchema.parse(
    await api.json(
      `/catalog/html/${encodeURIComponent(record.id)}/validations`,
      "POST",
      {
        requestId,
        expectedRevision: record.revision,
        programId: input.programId,
      },
      crypto.randomUUID(),
    ),
  );

  const deadline = Date.now() + 30_000;
  while (validation.status === "pending" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    validation = htmlValidationResultSchema.parse(
      await api.request(`/html-validations/${encodeURIComponent(requestId)}`),
    );
  }

  if (validation.status !== "passed") {
    throw new Error(
      `HTML 검증 실패 (${input.title}): ${validation.diagnostics.map((d) => d.phase).join(", ") || validation.status}`,
    );
  }

  const publication = await api.json<HtmlGraphicPublication>(
    `/catalog/html/${encodeURIComponent(record.id)}/publications`,
    "POST",
    {
      expectedRevision: record.revision,
      validationId: validation.id,
      programId: input.programId,
    },
    crypto.randomUUID(),
  );

  return { record, publication };
}

/**
 * 2단계: Figma형 네이티브 그래픽을 showpkg- 접두사로 저장하고 게시합니다.
 */
async function saveAndPublishNativeRole(
  api: GraphicApi,
  resources: StaticEditorResources,
  input: {
    id: string;
    title: string;
    programId: string;
    document: CompiledShowPackagePlan["roleMasters"][number]["nativeDocument"];
  },
): Promise<{ draft: DraftRecord; publication: GraphicPublication }> {
  const base = emptyStaticEditorDraft(
    api.workspace,
    input.title.slice(0, 160),
    input.programId,
  );
  const seeded = parseGraphicDraft({
    ...base,
    id: input.id,
  });
  const prepared = await resources.prepare(
    seeded,
    {
      title: input.title.slice(0, 160),
      document: input.document,
    },
    "workspace",
  );
  const created = api.record(
    await api.json<DraftRecord>(
      "/drafts",
      "POST",
      {
        draft: prepared,
        access: { scope: "workspace" },
      },
      crypto.randomUUID(),
    ),
  );

  const prep = await api.json<{ candidateDigest?: string }>(
    `/drafts/${encodeURIComponent(created.draft.id)}/publish/prepare`,
    "POST",
    { expectedRevision: created.draft.revision },
    crypto.randomUUID(),
  );

  const published = await api.json<{
    draft: DraftRecord["draft"];
    publication: GraphicPublication;
  }>(
    `/drafts/${encodeURIComponent(created.draft.id)}/publish`,
    "POST",
    {
      expectedRevision: created.draft.revision,
      ...(prep?.candidateDigest
        ? { disclosure: { candidateDigest: prep.candidateDigest } }
        : {}),
    },
    crypto.randomUUID(),
  );

  return {
    draft: { ...created, draft: published.draft },
    publication: published.publication,
  };
}

export function ConnectedShowBuilder() {
  useLocale();
  const api = useWorkspaceApi();
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const navigate = useNavigate();

  const [programs, setPrograms] = useState<Program[]>([]);
  const [selectedProgramId, setSelectedProgramId] = useState("");
  const resources = useMemo(
    () => new StaticEditorResources(api, window.location.origin),
    [api],
  );

  useEffect(() => {
    const abort = new AbortController();
    void libraryPages<Program>(api, "/programs", abort.signal, 100)
      .then((rows) => {
        if (abort.signal.aborted) return;
        setPrograms(rows);
        setSelectedProgramId((prev) => prev || (rows[0]?.id ?? ""));
      })
      .catch(() => {
        if (!abort.signal.aborted) setPrograms([]);
      });
    return () => abort.abort();
  }, [api]);

  const canBuild =
    api.allowed("draft.edit") &&
    api.allowed("graphic.publish") &&
    api.allowed("cuesheet.edit");

  const handleBuildPackage = async (
    plan: CompiledShowPackagePlan,
  ): Promise<BuiltShowPackageResult> => {
    if (!canBuild) {
      throw new Error(
        tr(
          "쇼 패키지를 생성하려면 그래픽 편집·게시 및 큐시트 편집 권한이 필요합니다.",
        ),
      );
    }

    const nonce = crypto.randomUUID().slice(0, 6);
    const pkgSlug = `${plan.packageSlug}-${nonce}`;
    const programId = selectedProgramId || null;
    const warnings: string[] = [];
    const builtAssets: BuiltPackageAsset[] = [];
    const roleBindings = new Map<ShowRoleKey, PublishedRoleBinding>();

    // 1단계: 중복이 제거된 4~5개의 역할 마스터만 생성·게시합니다.
    for (const master of plan.roleMasters) {
      const assetId = buildShowPackageAssetId(pkgSlug, master.role);
      if (master.targetKind === "native") {
        try {
          const nativeRes = await saveAndPublishNativeRole(api, resources, {
            id: assetId,
            title: master.title,
            programId: selectedProgramId,
            document: master.nativeDocument,
          });
          roleBindings.set(master.role, {
            kind: "native",
            draftId: nativeRes.draft.draft.id,
            graphicId: nativeRes.publication.definition.id,
            publicationRevision: nativeRes.publication.definition.revision,
            title: master.title,
            fieldIds: (master.nativeDocument.fields ?? []).map((f) => f.id),
          });
          builtAssets.push({
            id: nativeRes.draft.draft.id,
            title: master.title,
            kind: "native",
            roleOrPlugin: master.role,
            editHref: `/graphics/${encodeURIComponent(nativeRes.draft.draft.id)}/edit/?workspace=${encodeURIComponent(api.workspace)}`,
          });
          continue;
        } catch (err) {
          // 서체 미등록 등 네이티브 컴파일 제약 시 검증된 HTML 그래픽으로 자동 폴백합니다.
          warnings.push(
            tr(
              "{{value0}} 역할을 HTML 그래픽으로 대체 생성했습니다 ({{value1}}).",
              {
                value0: master.title,
                value1: messageFor(err),
              },
            ),
          );
        }
      }

      const htmlRes = await saveAndPublishHtmlAsset(api, {
        id: assetId,
        title: master.title,
        programId,
        document: master.htmlDocument,
      });
      roleBindings.set(master.role, {
        kind: "html",
        htmlId: htmlRes.publication.id,
        publicationRevision: htmlRes.publication.revision,
        title: master.title,
        stepId: master.htmlDocument.steps[0]?.id ?? "main",
      });
      builtAssets.push({
        id: htmlRes.record.id,
        title: master.title,
        kind: "html",
        roleOrPlugin: master.role,
        editHref: `/html-graphics/${encodeURIComponent(htmlRes.record.id)}/edit/?workspace=${encodeURIComponent(api.workspace)}`,
      });
    }

    // 2단계: 선택된 실시간 HTML 플러그인(스코어보드, 토론 타이머 등)을 생성·게시합니다.
    const publishedPlugins: Array<{
      title: string;
      publication: HtmlGraphicPublication;
      document: HtmlDocument;
    }> = [];
    for (const plugin of plan.pluginMasters) {
      const assetId = buildShowPackageAssetId(pkgSlug, plugin.pluginId);
      const htmlRes = await saveAndPublishHtmlAsset(api, {
        id: assetId,
        title: plugin.title,
        programId,
        document: plugin.htmlDocument,
      });
      publishedPlugins.push({
        title: plugin.title,
        publication: htmlRes.publication,
        document: plugin.htmlDocument,
      });
      builtAssets.push({
        id: htmlRes.record.id,
        title: plugin.title,
        kind: "html",
        roleOrPlugin: plugin.pluginId,
        editHref: `/html-graphics/${encodeURIComponent(htmlRes.record.id)}/edit/?workspace=${encodeURIComponent(api.workspace)}`,
      });
    }

    // 3단계: 큐시트를 생성하고 모든 장면(Section) + 큐(Item)를 역할 마스터에 바인딩합니다.
    const cuesheetId = crypto.randomUUID();
    const createdCue = await api.json<CuesheetRecord>(
      "/cuesheets",
      "POST",
      {
        id: cuesheetId,
        title: plan.showTitle.slice(0, 160),
        programId,
        airDate: null,
        airTime: null,
      },
      crypto.randomUUID(),
    );

    const items: CuesheetItem[] = [];
    let boundCueCount = 0;

    for (const scene of plan.scenes) {
      items.push({
        schemaVersion: 1,
        kind: "section",
        workspaceId: api.workspace,
        cuesheetId,
        id: crypto.randomUUID(),
        revision: 1,
        title: scene.title.trim().slice(0, 160) || "장면",
        parentId: null,
      });

      for (const cue of scene.cues) {
        const binding = roleBindings.get(cue.role);
        if (!binding) continue;
        const cueTitle = (cue.headline || cue.badge || "자막 큐")
          .trim()
          .slice(0, 160);

        if (binding.kind === "native") {
          const values: Record<string, string> = {};
          if (binding.fieldIds.includes("badge")) values.badge = cue.badge;
          if (binding.fieldIds.includes("headline"))
            values.headline = cue.headline;
          if (binding.fieldIds.includes("body")) values.body = cue.body;
          if (binding.fieldIds.includes("source")) values.source = cue.source;

          items.push({
            schemaVersion: 1,
            workspaceId: api.workspace,
            cuesheetId,
            id: crypto.randomUUID(),
            revision: 1,
            title: cueTitle,
            parentId: null,
            instance: {
              id: crypto.randomUUID(),
              revision: 1,
              definitionRef: {
                id: binding.graphicId,
                revision: binding.publicationRevision,
              },
              variantId: null,
              overrides: {},
            },
            data: {
              revision: 1,
              values,
            },
          });
          boundCueCount += 1;
        } else {
          items.push({
            schemaVersion: 1,
            kind: "html",
            workspaceId: api.workspace,
            cuesheetId,
            id: crypto.randomUUID(),
            revision: 1,
            title: cueTitle,
            parentId: null,
            ref: {
              id: binding.htmlId,
              revision: binding.publicationRevision,
            },
            htmlInputs: {
              badge: cue.badge,
              headline: cue.headline,
              body: cue.body,
              source: cue.source,
            },
            htmlStep: binding.stepId,
          });
          boundCueCount += 1;
        }
      }
    }

    if (publishedPlugins.length > 0) {
      items.push({
        schemaVersion: 1,
        kind: "section",
        workspaceId: api.workspace,
        cuesheetId,
        id: crypto.randomUUID(),
        revision: 1,
        title: tr("실시간 HTML 플러그인"),
        parentId: null,
      });
      for (const plug of publishedPlugins) {
        items.push({
          schemaVersion: 1,
          kind: "html",
          workspaceId: api.workspace,
          cuesheetId,
          id: crypto.randomUUID(),
          revision: 1,
          title: plug.title.slice(0, 160),
          parentId: null,
          ref: {
            id: plug.publication.id,
            revision: plug.publication.revision,
          },
          htmlInputs: {},
          htmlStep: plug.document.steps[0]?.id ?? "default",
        });
        boundCueCount += 1;
      }
    }

    const savedCue = await api.json<CuesheetRecord>(
      `/cuesheets/${encodeURIComponent(cuesheetId)}`,
      "PUT",
      {
        expectedRevision: createdCue.cuesheet.revision,
        title: plan.showTitle.slice(0, 160),
        airDate: null,
        airTime: null,
        programId,
        items,
        itemDesignSources: {},
      },
      crypto.randomUUID(),
    );

    // 4단계: 권한이 있으면 송출 프로젝트까지 한 번에 연결합니다.
    let playoutProjectId: string | undefined;
    let playoutHref: string | undefined;
    if (api.allowed("playout.edit")) {
      try {
        const nextProjectId = crypto.randomUUID();
        await api.json(
          "/playout-projects",
          "POST",
          {
            id: nextProjectId,
            title: `${plan.showTitle} · 송출`.slice(0, 160),
            outlet: "tv",
            cuesheet: {
              id: savedCue.cuesheet.id,
              expectedRevision: savedCue.cuesheet.revision,
            },
            layout: {
              unit: "gu",
              gapGu: 1,
              paddingGu: 1,
              blockGu: 2,
            },
          },
          crypto.randomUUID(),
        );
        playoutProjectId = nextProjectId;
        playoutHref = `/playout/${encodeURIComponent(nextProjectId)}/?workspace=${encodeURIComponent(api.workspace)}`;
      } catch (err) {
        warnings.push(
          tr(
            "큐시트는 생성되었으나 송출 프로젝트 연결을 건너뛰었습니다 ({{value0}}).",
            {
              value0: messageFor(err),
            },
          ),
        );
      }
    }

    return {
      showTitle: plan.showTitle,
      cuesheetId: savedCue.cuesheet.id,
      cuesheetHref: `/cuesheets/${encodeURIComponent(savedCue.cuesheet.id)}/?workspace=${encodeURIComponent(api.workspace)}`,
      playoutProjectId,
      playoutHref,
      cueCount: boundCueCount,
      assets: builtAssets,
      warnings,
      mode: "connected",
    };
  };

  // Tier 3 승격: 격리된 showpkg-* 자산을 공용 /graphics 또는 /html-graphics 라이브러리로 복제 승격
  const handlePromoteAsset = async (
    asset: BuiltPackageAsset,
  ): Promise<string | null> => {
    const promotedId = buildPromotedAssetId(
      asset.id,
      crypto.randomUUID().slice(0, 6),
    );
    const cleanTitle =
      asset.title.replace(/^\[[^\]]+\]\s*/, "").trim() || asset.title;

    if (asset.kind === "native") {
      const record = api.record(
        await api.request<DraftRecord>(
          `/drafts/${encodeURIComponent(asset.id)}`,
        ),
      );
      const nextGraphicId = crypto.randomUUID();
      const promotedDraft = parseGraphicDraft({
        ...structuredClone(record.draft),
        id: promotedId,
        graphicId: nextGraphicId,
        revision: 1,
        basePublication: null,
        metadata: {
          ...record.draft.metadata,
          title: cleanTitle,
        },
        scene: {
          ...structuredClone(record.draft.scene),
          id: nextGraphicId,
          revision: 1,
        },
      });
      await api.json<DraftRecord>(
        "/drafts",
        "POST",
        {
          draft: promotedDraft,
          access: { scope: "workspace" },
        },
        crypto.randomUUID(),
      );
      return promotedId;
    }

    const htmlRecord = await api.request<CatalogRecord>(
      `/catalog/html/${encodeURIComponent(asset.id)}`,
    );
    await api.json<CatalogRecord>(
      "/catalog/html",
      "POST",
      {
        id: promotedId,
        scope: "private",
        value: {
          ...structuredClone(htmlRecord.value),
          title: cleanTitle,
        },
      },
      crypto.randomUUID(),
    );
    return promotedId;
  };

  return (
    <ShowBuilderSurface
      mode="connected"
      parents={[
        {
          label: tr("대시보드"),
          to: "/dashboard/",
          search: { workspace: api.workspace },
          ariaLabel: tr("대시보드로 돌아가기"),
        },
      ]}
      programs={programs.map((p) => ({ id: p.id, title: p.title }))}
      selectedProgramId={selectedProgramId}
      onSelectProgram={setSelectedProgramId}
      canBuild={canBuild}
      onBuildPackage={handleBuildPackage}
      onPromoteAsset={handlePromoteAsset}
      onOpenHref={(href) => {
        void navigate({ to: href as never });
      }}
    />
  );
}
