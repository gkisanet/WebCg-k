import { Upload } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import { FontLibrarySurface } from "../../features/assets/FontLibrarySurface";
import {
  cssFamily,
  fontFamilies,
  type SpecimenFamily,
} from "../../features/assets/font-library-data";
import { graphicImageAssetPath } from "../../features/graphic-editor/graphic-image-source";
import { tr, useLocale } from "../../i18n";
import {
  messageFor,
  type RegisteredFont,
  type StoredAsset,
} from "../../services/api";
import { useWorkspaceApi } from "../context";
import { GlobalShareControl } from "../library/GlobalSharing";
import { libraryPages } from "../library/library-api";
import {
  ArchiveNavigation,
  ResourceArchiveAction,
} from "../library/ResourceArchiveAction";
import { FontUploadDialog } from "./FontUploadDialog";

type FontAsset = Extract<StoredAsset, { kind: "font" }>;
export function Fonts() {
  useLocale();
  const api = useWorkspaceApi();
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const [uploadOpen, setUploadOpen] = useState(false);
  const uploadTrigger = useRef<HTMLButtonElement>(null);
  const [catalog, setCatalog] = useState<RegisteredFont[]>([]),
    [assets, setAssets] = useState<FontAsset[]>([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState<string | null>(null),
    [attempt, setAttempt] = useState(0);
  const currentApi = useRef(api);
  currentApi.current = api;
  const active = useRef(true);
  const keys = useRef(new Map<string, string>()),
    faces = useRef(new Set<FontFace>());
  const loads = useRef(new Map<string, Promise<void>>());
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setUploadOpen(false);
    setCatalog([]);
    setAssets([]);
    setLoading(true);
    setError("");
    void Promise.all([
      api.request<{ items: RegisteredFont[] }>("/registered-fonts", {
        signal: abort.signal,
      }),
      libraryPages<StoredAsset>(
        api,
        "/assets?kind=font&scope=all",
        abort.signal,
        100,
      ),
    ])
      .then(([registered, actual]) => {
        if (!Array.isArray(registered.items))
          throw new Error("invalid_response");
        const checked = actual.map((a) => {
          const value = api.asset(a);
          if (value.kind !== "font") throw new Error("invalid_response");
          return value;
        });
        if (!abort.signal.aborted) {
          setCatalog(registered.items);
          setAssets(checked);
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(messageFor(e));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, attempt]);
  useEffect(() => {
    void api;
    active.current = true;
    const loaded = faces.current;
    const pending = loads.current;
    return () => {
      active.current = false;
      for (const face of loaded) document.fonts.delete(face);
      loaded.clear();
      pending.clear();
    };
  }, [api]);
  const families = useMemo(() => {
    const groups = new Map<string, SpecimenFamily>();
    for (const font of catalog) {
      const name = font.editorFace?.family ?? font.name;
      const id = `registered-${encodeURIComponent(name)}`;
      let family = groups.get(id);
      if (!family) {
        const known = fontFamilies.find(
          (f) =>
            f.id === name ||
            f.file.toLowerCase() === name.toLowerCase() ||
            f.name === name,
        );
        family = {
          id,
          name: known?.name ?? name,
          file: name,
          category: known?.category ?? "방송용",
          weights: [],
          source: font.source,
        };
        groups.set(id, family);
      }
      if (!family.weights.includes(font.weight))
        family.weights.push(font.weight);
    }
    for (const asset of assets)
      if (asset.fontInfo) {
        const id = `uploaded-${asset.id}-${asset.revision}`;
        groups.set(id, {
          id,
          name: asset.name,
          file: asset.fontInfo.family,
          category: "사용자",
          weights: [asset.descriptor.weight],
          source: asset.source,
        });
      }
    for (const family of groups.values()) family.weights.sort((a, b) => a - b);
    return [...groups.values()];
  }, [catalog, assets]);
  const findFont = useCallback(
    (family: SpecimenFamily, weight: number) =>
      catalog.find(
        (f) =>
          (f.editorFace?.family ?? f.name) === family.file &&
          f.weight === weight,
      ),
    [catalog],
  );
  const findAsset = useCallback(
    (family: SpecimenFamily, weight: number) =>
      assets.find(
        (a) =>
          family.id === `uploaded-${a.id}-${a.revision}` &&
          a.descriptor.weight === weight,
      ) ??
      assets.find(
        (a) =>
          !!a.registeredKey &&
          a.registeredKey === findFont(family, weight)?.key,
      ),
    [assets, findFont],
  );
  const registered = useCallback(
    (family: SpecimenFamily, weight: number) => !!findAsset(family, weight),
    [findAsset],
  );
  const load = useCallback(
    (family: SpecimenFamily, weight: number) => {
      const asset = findAsset(family, weight);
      const approved = findFont(family, weight);
      const path = approved
        ? `/registered-fonts/${encodeURIComponent(approved.key)}/content`
        : asset
          ? `${graphicImageAssetPath(asset.descriptor.url, api.base, location.origin).path}/content`
          : null;
      if (!path) return Promise.reject(new Error("font_not_found"));
      const key = JSON.stringify([
        path,
        approved?.sha256,
        cssFamily(family),
        weight,
      ]);
      const existing = loads.current.get(key);
      if (existing) return existing;
      const pending = (async () => {
        const buffer = await api.request<ArrayBuffer>(path, {}, (r) =>
          r.arrayBuffer(),
        );
        const font = new FontFace(cssFamily(family), buffer, {
          weight: String(weight),
          style: approved?.style ?? asset?.descriptor.style ?? "normal",
        });
        await font.load();
        if (
          !active.current ||
          currentApi.current !== api ||
          !api.allowed("asset.use")
        )
          return;
        document.fonts.add(font);
        faces.current.add(font);
      })().catch((error) => {
        if (loads.current.get(key) === pending) loads.current.delete(key);
        throw error;
      });
      loads.current.set(key, pending);
      return pending;
    },
    [api, findAsset, findFont],
  );
  const register = async (font: RegisteredFont) => {
    if (busy) return;
    setBusy(font.key);
    setError("");
    const key = keys.current.get(font.key) ?? crypto.randomUUID();
    keys.current.set(font.key, key);
    try {
      const asset = api.asset(
        await api.json<StoredAsset>(
          "/assets/fonts",
          "POST",
          { registeredKey: font.key },
          key,
        ),
      );
      if (asset.kind !== "font") throw new Error("invalid_response");
      if (currentApi.current !== api || !api.allowed("font.register")) return;
      setAssets((old) => [
        ...old.filter((a) => a.registeredKey !== font.key),
        asset,
      ]);
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      {error && (
        <p className="page" role="alert">
          {tr(error)}
          <Button variant="outline" onClick={() => setAttempt((a) => a + 1)}>
            {tr("다시 불러오기")}
          </Button>
        </p>
      )}
      {loading ? (
        <p className="page" role="status">
          {tr("폰트 목록을 불러오는 중…")}
        </p>
      ) : (
        <FontLibrarySurface
          listNavigation={
            <ArchiveNavigation
              kind="font"
              changed={() => setAttempt((a) => a + 1)}
            />
          }
          listHref={`/fonts/?workspace=${encodeURIComponent(api.workspace)}`}
          sessionKey={`${api.owner}:${api.workspace}:fonts`}
          families={families}
          description={tr(
            "서체를 비교하고 제작에 쓸 굵기를 작업공간에 추가합니다.",
          )}
          notice={tr("견본 문구 변경은 방송 그래픽에 영향을 주지 않습니다.")}
          faceStyle={(family, weight) =>
            (findAsset(family, weight)?.descriptor.style ??
              findFont(family, weight)?.style) === "italic"
              ? "italic"
              : "normal"
          }
          faceDescription={(family, weight) =>
            `${(findAsset(family, weight)?.descriptor.style ?? findFont(family, weight)?.style) === "italic" ? "기울임" : "보통"} · ${(findAsset(family, weight)?.mimeType ?? "font/woff2").replace("font/", "").toUpperCase()}${registered(family, weight) ? "" : " · 기본 제공"}`
          }
          headingActions={
            <Button
              ref={uploadTrigger}
              variant="outline"
              disabled={
                !api.allowed("font.register") ||
                !api.allowed("asset.upload") ||
                !!busy
              }
              onClick={() => setUploadOpen(true)}
            >
              <Upload size={16} />
              {tr("폰트 업로드")}
            </Button>
          }
          load={load}
          registered={registered}
          faceActions={(family, weight) => {
            const asset = findAsset(family, weight);
            if (asset)
              return (
                <>
                  <span>{tr("추가됨")}</span>
                  <GlobalShareControl
                    kind="font"
                    id={asset.id}
                    revision={asset.revision}
                    title={asset.name}
                    localScope={asset.access.scope}
                    privateLabel={tr("나만 보기")}
                    compact
                  />
                  <ResourceArchiveAction
                    kind="font"
                    id={asset.id}
                    title={asset.name}
                    changed={() => setAttempt((a) => a + 1)}
                  />
                </>
              );
            if (family.id.startsWith("uploaded-"))
              return (
                <span>
                  {tr("사용 가능 ·{{value0}}{{value1}}", {
                    value0: " ",
                    value1:
                      findAsset(family, weight)?.descriptor.style === "italic"
                        ? tr("기울임")
                        : tr("보통"),
                  })}
                </span>
              );
            const font = findFont(family, weight);
            if (font?.registration?.archivedAt)
              return (
                <>
                  <span>{tr("작업공간에서 제외됨")}</span>
                  <ResourceArchiveAction
                    kind="font"
                    id={font.registration.assetId}
                    title={font.name}
                    action="restore"
                    changed={() => setAttempt((a) => a + 1)}
                  />
                </>
              );
            return font ? (
              <Button
                variant="outline"
                size="sm"
                disabled={
                  !api.allowed("font.register") ||
                  !!busy ||
                  registered(family, weight)
                }
                title={
                  api.allowed("font.register")
                    ? tr(
                        "이 굵기를 작업공간 멤버가 제작에 사용할 수 있도록 추가합니다.",
                      )
                    : tr("폰트를 추가할 권한이 없습니다.")
                }
                onClick={() => void register(font)}
              >
                {registered(family, weight)
                  ? tr("사용 가능")
                  : busy === font.key
                    ? tr("추가 중…")
                    : tr("작업공간에 추가")}
              </Button>
            ) : null;
          }}
          rights={(family) =>
            family.id.startsWith("uploaded-") ? (
              (() => {
                const asset = findAsset(family, family.weights[0] ?? 400);
                return asset ? (
                  <dl>
                    <div>
                      <dt>{tr("파일 서체")}</dt>
                      <dd>
                        {asset.fontInfo?.family} · {asset.fontInfo?.subfamily} ·{" "}
                        {asset.fontInfo?.variable
                          ? tr("가변 파일의 기본 굵기")
                          : tr("고정 굵기")}
                      </dd>
                    </div>
                    <div>
                      <dt>{tr("라이선스")}</dt>
                      <dd>{asset.license}</dd>
                    </div>
                    <div>
                      <dt>{tr("이용 범위")}</dt>
                      <dd>
                        {asset.access.scope === "workspace"
                          ? tr("워크스페이스")
                          : tr("개인")}
                      </dd>
                    </div>
                    {asset.source && (
                      <div>
                        <dt>{tr("출처")}</dt>
                        <dd>
                          <a
                            href={asset.source}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {tr("공식 배포처")}
                          </a>
                        </dd>
                      </div>
                    )}
                  </dl>
                ) : null;
              })()
            ) : (
              <dl>
                {catalog
                  .filter(
                    (f) => (f.editorFace?.family ?? f.name) === family.file,
                  )
                  .map((f) => {
                    const known = fontFamilies.find(
                      (font) => font.id === family.file,
                    );
                    return (
                      <div key={f.key}>
                        <dt>
                          {tr("{{value0}} · 라이선스", { value0: f.weight })}
                        </dt>
                        <dd>
                          {known ? "SIL Open Font License 1.1" : f.license} ·{" "}
                          {known && (
                            <a
                              href={`/fonts/${known.file}-LICENSE.txt`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {tr("라이선스 원문")}
                            </a>
                          )}{" "}
                          <a href={f.source} target="_blank" rel="noreferrer">
                            {tr("공식 배포처")}
                          </a>
                        </dd>
                      </div>
                    );
                  })}
              </dl>
            )
          }
        />
      )}
      {uploadOpen && (
        <FontUploadDialog
          onRestoreFocus={() => uploadTrigger.current?.focus()}
          key={`${api.owner}:${api.workspace}`}
          api={api}
          onClose={() => setUploadOpen(false)}
          onUploaded={(asset) => {
            if (currentApi.current !== api || asset.kind !== "font") return;
            setAssets((old) => [...old, asset]);
            setUploadOpen(false);
          }}
        />
      )}
    </>
  );
}
