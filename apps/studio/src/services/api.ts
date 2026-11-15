import type {
  CuesheetFieldVersions,
  ImageAssetMetadata,
  ImageAssetOriginal,
  ProgramSlot,
  SvgSource,
} from "@webcg/contracts";
import {
  type CuesheetItem,
  cuesheetPlayoutStatusSchema,
  type FontAsset,
  type GraphicDraft,
  type GraphicPublication,
  type ImageAsset,
  type PlayoutUrgentPreviewRequest,
  parseGraphicDraft,
  parseGraphicPublication,
  playoutEventsSchema,
  playoutMonitorDetailSchema,
  playoutMonitorPageSchema,
  playoutOutputSnapshotKey,
  playoutSourceReviewResponseSchema,
  playoutUrgentPreviewRequestSchema,
  playoutUrgentPreviewResponseSchema,
} from "@webcg/contracts";
import {
  type PlayoutEventChanges,
  PlayoutEventStream,
} from "./playout-event-stream";
import {
  isPlayoutObservationRead,
  PlayoutRequestPriority,
} from "./playout-request-priority";
import type { StudioSession } from "./session";

export type ResourceScope = "private" | "workspace";
export type ScopeFilter = ResourceScope | "all";
export type ResourceAccess = {
  scope: ResourceScope;
  ownerActorId: string | null;
};
export const scopeLabel = (scope: ResourceScope) =>
  scope === "private" ? "개인 초안" : "팀 초안";
export type DraftRecord = {
  draft: GraphicDraft;
  archived: boolean;
  access: ResourceAccess;
};
export type DraftSummary = {
  access: ResourceAccess;
  id: string;
  graphicId: string;
  revision: number;
  metadata: GraphicDraft["metadata"];
  updatedAt: string;
};
export type Page<T> = { items: T[]; nextCursor: string | null };
export type Program = {
  id: string;
  workspaceId: string;
  title: string;
  revision: number;
  updatedAt: string;
  slots?: ProgramSlot[];
};
export type PublicationPreparation = {
  /** Read-only candidate, not a stored/usable publication. */
  motionCandidate?: GraphicPublication;
  draftId: string;
  draftRevision: number;
  title: string;
  publicationRevision: number;
  candidateDigest: string;
  assets: {
    id: string;
    revision: number;
    kind: "image" | "font";
    name: string;
    sha256: string;
    byteLength: number;
    workspaceUsable: boolean;
  }[];
};
export type PublicationSummary = {
  sourceDraftAccessible: boolean;
  graphicId: string;
  revision: number;
  metadata: GraphicDraft["metadata"];
  sourceDraft: { id: string; revision: number };
  createdAt: string;
  fieldCount: number;
  width: number;
  height: number;
};
export type PublicationRecord = {
  publication: GraphicPublication;
  draft: GraphicDraft;
};
export type ProgramDesignRef = { id: string; revision: number };
export type ItemDesignSource = {
  programId: string;
  design: ProgramDesignRef;
} | null;
export type NewItemDesignSource = ItemDesignSource | "unknown";
export type CuesheetHead = {
  structureRevision?: number;
  fieldVersions?: CuesheetFieldVersions;
  schemaVersion: 1;
  workspaceId: string;
  id: string;
  revision: number;
  title: string;
  airDate: string | null;
  airTime?: string | null;
  assigneeActorId?: string | null;
  programId: string | null;
  designRef?: ProgramDesignRef | null;
  designExcludedItemIds?: string[];
  designSourceRefs?: Record<string, ItemDesignSource>;
};
export type CuesheetSummary = {
  id: string;
  title: string;
  revision: number;
  airDate: string | null;
  airTime: string | null;
  assigneeActorId: string | null;
  programId: string | null;
  itemCount: number;
  updatedAt: string;
};
export type CuesheetRecord = { cuesheet: CuesheetHead; items: CuesheetItem[] };
export type StoredAsset = {
  access: ResourceAccess & { workspaceUsable: boolean };
  id: string;
  revision: number;
  name: string;
  workspaceId: string;
  byteLength: number;
  sha256?: string;
} & (
  | {
      kind: "font";
      descriptor: FontAsset;
      registeredKey?: string;
      fontInfo?: {
        family: string;
        subfamily: string;
        postscript: string;
        weight: number;
        style: "normal" | "italic";
        variable: boolean;
      };
      mimeType?: string;
      license: string;
      source: string;
    }
  | {
      kind: "image";
      descriptor: ImageAsset;
      width: number;
      height: number;
      metadata?: ImageAssetMetadata;
      original?: ImageAssetOriginal;
      vector?: SvgSource;
    }
);
export type RegisteredFont = {
  key: string;
  name: string;
  weight: number;
  style: string;
  license: string;
  source: string;
  sha256?: string;
  editorFace?: { family: string; weight: number };
  registration?: { assetId: string; archivedAt: string | null };
};
export type Audit = {
  id: string;
  actorId: string;
  action: string;
  beforeRevision: number | null;
  afterRevision: number;
  createdAt: string;
  changedSections: string[];
};

export class RequestError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}
export class GraphicApi {
  private readonly playoutPriority = new PlayoutRequestPriority();
  private eventTopics = true;
  private readonly playoutEvents = new PlayoutEventStream(
    async (after, signal) => {
      const query = new URLSearchParams({
        ...(after ? { after } : {}),
        ...(this.eventTopics ? { topics: "v1" } : {}),
      });
      try {
        return playoutEventsSchema.parse(
          await this.request<unknown>(
            `/playout-events${query.size ? `?${query}` : ""}`,
            { signal },
          ),
        );
      } catch (error) {
        if (
          !this.eventTopics ||
          !(error instanceof RequestError) ||
          error.status !== 400
        )
          throw error;
        // A rolling deployment can still reach an older API. Reconnect broadly.
        this.eventTopics = false;
        return playoutEventsSchema.parse(
          await this.request<unknown>("/playout-events", { signal }),
        );
      }
    },
    () => this.allowed(),
  );
  /** Change hints only: readers keep their own authorization and freshness checks.
   * The cursor is retained across reads, so a change during refresh is not lost. */
  watchPlayout(
    signal: AbortSignal,
    changed: (changes?: PlayoutEventChanges) => void | Promise<void>,
  ) {
    return this.playoutEvents.watch(signal, changed);
  }
  readonly base: string;
  constructor(
    readonly session: StudioSession,
    readonly owner: string,
    readonly workspace: string,
    private fetcher: typeof fetch = (...args) => fetch(...args),
  ) {
    this.base = `/api/v2/workspaces/${encodeURIComponent(workspace)}`;
  }
  allowed(cap = "draft.read") {
    const state = this.session.snapshot();
    return (
      state.phase === "ready" &&
      state.ownerId === this.owner &&
      !!state.access?.workspaces
        .find((w) => w.id === this.workspace)
        ?.capabilities.some((c) => c === cap)
    );
  }
  isDesigner() {
    return (
      this.allowed() &&
      this.session
        .snapshot()
        .access?.workspaces.find((w) => w.id === this.workspace)?.jobRole ===
        "designer"
    );
  }
  async request<T>(
    path: string,
    init: RequestInit = {},
    read: (response: Response) => Promise<T> = (response) => response.json(),
    timeoutMs = 15000,
  ): Promise<T> {
    if (!this.allowed()) throw new RequestError(401, "unauthenticated");
    const method = (init.method ?? "GET").toUpperCase();
    if (
      method === "POST" &&
      /^\/playout-projects\/[^/]+\/sessions\/[^/]+\/commands$/.test(path)
    )
      this.playoutPriority.command();
    const observation = method === "GET" && isPlayoutObservationRead(path);
    const readDeadline = observation ? this.playoutPriority.readDeadline() : 0;
    const context = new AbortController();
    const unsubscribe = this.session.subscribe(() => {
      if (!this.allowed()) context.abort();
    });
    const signal = AbortSignal.any([
      context.signal,
      ...(init.signal ? [init.signal] : []),
      AbortSignal.timeout(Math.min(90000, Math.max(1000, timeoutMs))),
    ]);
    try {
      const deferred = observation
        ? this.playoutPriority.wait(signal, readDeadline)
        : undefined;
      if (deferred) await deferred;
      // The session already holds the server-verified token. Avoid yielding
      // behind a React render before dispatching a latency-sensitive command.
      const token =
        typeof this.session.accessTokenNow === "function"
          ? this.session.accessTokenNow()
          : await this.session.accessToken();
      if (!token || !this.allowed())
        throw new RequestError(401, "unauthenticated");
      signal.throwIfAborted();
      const response = await this.fetcher(this.base + path, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${token}` },
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        signal,
      });
      signal.throwIfAborted();
      if (!this.allowed()) throw new RequestError(401, "unauthenticated");
      if (response.status === 401) this.session.lock(token);
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new RequestError(
          response.status,
          body?.error?.code ?? "request_failed",
        );
      }
      const processing = observation
        ? this.playoutPriority.wait(signal, readDeadline)
        : undefined;
      if (processing) await processing;
      signal.throwIfAborted();
      if (!this.allowed()) throw new RequestError(401, "unauthenticated");
      const body = await read(response);
      signal.throwIfAborted();
      if (!this.allowed()) throw new RequestError(401, "unauthenticated");
      return body;
    } finally {
      unsubscribe();
    }
  }

  blob(path: string) {
    return this.request<Blob>(path, {}, (response) => response.blob());
  }

  async cuesheetPlayoutStatus(
    cuesheetId: string,
    after: string | null = null,
    signal?: AbortSignal,
  ) {
    const value = cuesheetPlayoutStatusSchema.parse(
      await this.request(
        `/cuesheets/${encodeURIComponent(cuesheetId)}/playout-status${after ? `?after=${encodeURIComponent(after)}` : ""}`,
        { signal },
      ),
    );
    if (
      value.workspaceId !== this.workspace ||
      value.cuesheetId !== cuesheetId ||
      value.sessions.some(
        (session) =>
          session.identity.workspaceId !== this.workspace ||
          session.identity.kind !== "rehearsal" ||
          session.identity.projectId !== session.project.id,
      )
    )
      throw new Error("invalid_cuesheet_playout_scope");
    return value;
  }

  async playoutMonitorList(
    outlet: "1TV" | "2TV",
    after: string | null = null,
    signal?: AbortSignal,
  ) {
    const value = playoutMonitorPageSchema.parse(
      await this.request(
        `/playout-observations?outlet=${encodeURIComponent(outlet)}${after ? `&after=${encodeURIComponent(after)}` : ""}`,
        { signal },
      ),
    );
    if (
      value.workspaceId !== this.workspace ||
      value.outlet !== outlet ||
      value.items.some(
        (item) =>
          item.identity.workspaceId !== this.workspace ||
          item.project.outlet !== outlet ||
          item.identity.projectId !== item.project.id ||
          (after !== null && item.identity.sessionId === after),
      ) ||
      (after !== null && value.nextCursor === after)
    )
      throw new Error("invalid_playout_monitor_page_scope");
    return value;
  }

  async playoutSourceReview(
    projectId: string,
    sequenceId: string,
    signal?: AbortSignal,
  ) {
    const value = playoutSourceReviewResponseSchema.parse(
      await this.request(
        `/playout-projects/${encodeURIComponent(projectId)}/source-review?sequenceId=${encodeURIComponent(sequenceId)}`,
        { signal },
      ),
    );
    signal?.throwIfAborted();
    if (!this.allowed()) throw new RequestError(403, "forbidden");
    if (
      value.review.workspaceId !== this.workspace ||
      value.review.projectId !== projectId ||
      value.review.sequenceId !== sequenceId
    )
      throw new Error("invalid_playout_source_review_scope");
    return value;
  }

  async playoutUrgentPreview(
    projectId: string,
    request: PlayoutUrgentPreviewRequest,
    signal?: AbortSignal,
  ) {
    if (!this.allowed("playout.edit")) throw new RequestError(403, "forbidden");
    const body = playoutUrgentPreviewRequestSchema.parse(request);
    const value = playoutUrgentPreviewResponseSchema.parse(
      await this.json(
        `/playout-projects/${encodeURIComponent(projectId)}/urgent-preview`,
        "POST",
        body,
        undefined,
        signal,
      ),
    );
    signal?.throwIfAborted();
    if (!this.allowed("playout.edit")) throw new RequestError(403, "forbidden");
    if (
      value.expectedRevision !== body.expectedRevision ||
      value.sequenceId !== body.sequenceId ||
      value.usage.workspaceId !== this.workspace ||
      value.sourceOrigin.workspaceId !== this.workspace ||
      (body.source.kind === "publication" &&
        (value.sourceOrigin.kind !== "publication" ||
          value.sourceOrigin.definitionRef.id !==
            body.source.definitionRef.id ||
          value.sourceOrigin.definitionRef.revision !==
            body.source.definitionRef.revision)) ||
      (body.source.kind === "cue" &&
        (value.sourceOrigin.kind !== "cue" ||
          value.sourceOrigin.sourceItemId !== body.source.sourceItemId)) ||
      (body.source.kind === "waiting" &&
        value.usage.id !== body.source.waitingId)
    )
      throw new Error("invalid_playout_urgent_preview_scope");
    return value;
  }

  async playoutMonitorDetail(sessionId: string, signal?: AbortSignal) {
    if (!this.allowed("asset.use")) throw new RequestError(403, "forbidden");
    const value = playoutMonitorDetailSchema.parse(
      await this.request(
        `/playout-observations/${encodeURIComponent(sessionId)}`,
        { signal },
      ),
    );
    if (
      value.workspaceId !== this.workspace ||
      value.observation.identity.workspaceId !== this.workspace ||
      value.observation.identity.sessionId !== sessionId
    )
      throw new Error("invalid_playout_monitor_detail_scope");
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(playoutOutputSnapshotKey(value.snapshot)),
    );
    signal?.throwIfAborted();
    if (!this.allowed("asset.use")) throw new RequestError(403, "forbidden");
    const hash = [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    if (hash !== value.observation.observed.hash)
      throw new Error("invalid_playout_monitor_detail_hash");
    return value;
  }

  json<T>(
    path: string,
    method: string,
    body: unknown,
    key?: string,
    signal?: AbortSignal,
  ) {
    return this.request<T>(path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      body: JSON.stringify(body),
      signal,
    });
  }
  record(value: DraftRecord): DraftRecord {
    const draft = parseGraphicDraft(value.draft);
    if (
      draft.workspaceId !== this.workspace ||
      typeof value.archived !== "boolean" ||
      !this.validAccess(value.access)
    )
      throw new Error("invalid_response");
    return { draft, archived: value.archived, access: value.access };
  }
  validAccess(access: ResourceAccess | undefined): access is ResourceAccess {
    return (
      !!access &&
      (access.scope === "workspace" || access.scope === "private") &&
      (access.ownerActorId === null ||
        typeof access.ownerActorId === "string") &&
      (access.scope !== "private" || access.ownerActorId === this.owner)
    );
  }
  asset(value: StoredAsset): StoredAsset {
    const publishedPrivate =
      value.access?.scope === "private" &&
      typeof value.access.ownerActorId === "string" &&
      value.access.workspaceUsable === true;
    if (
      value.workspaceId !== this.workspace ||
      !(publishedPrivate || this.validAccess(value.access)) ||
      typeof value.access.workspaceUsable !== "boolean"
    )
      throw new Error("invalid_response");
    return value;
  }
  /** Validates both halves so a published response can never be treated as a draft save. */
  publication(value: PublicationRecord): PublicationRecord {
    const publication = parseGraphicPublication(value.publication);
    const draft = parseGraphicDraft(value.draft);
    if (
      publication.workspaceId !== this.workspace ||
      draft.workspaceId !== this.workspace ||
      publication.definition.id !== draft.graphicId ||
      draft.basePublication?.revision !== publication.definition.revision
    )
      throw new Error("invalid_response");
    return { publication, draft };
  }
}

export function messageFor(error: unknown) {
  if (error instanceof RequestError) {
    if (["playout_lease_busy", "playout_lease_fenced"].includes(error.code))
      return "조작자가 변경됐습니다. 현재 조작자를 확인해 주세요.";
    if (error.code === "playout_lease_expired")
      return "조작권이 만료됐습니다. 조작하기를 눌러 다시 가져오세요.";
    if (error.code === "playout_renderer_not_ready")
      return "출력창의 연결 또는 준비 완료를 확인하지 못했습니다. 출력창을 열거나 다시 연결한 뒤 송출하세요.";
    if (error.code === "playout_renderer_fenced")
      return "출력창 연결이 변경됐습니다. 현재 프로젝트의 출력창을 다시 연결하세요.";
    if (error.code === "playout_progress_conflict")
      return "다른 송출 조작으로 출력 상태가 변경됐습니다. 현재 PGM을 확인한 뒤 다시 송출하세요.";
    if (error.code === "playout_preparation_changed")
      return "송출 준비 이후 프로젝트 또는 출력 기준이 변경됐습니다. 현재 PVW를 다시 확인한 뒤 송출하세요.";
    if (error.code === "playout_command_expired")
      return "송출 요청의 대기 시간이 지났습니다. 출력 연결을 확인한 뒤 다시 송출하세요.";
    if (error.code === "playout_session_busy")
      return "이전 송출 요청의 적용을 확인하고 있습니다. 결과 확인 후 다시 조작하세요.";
    if (error.code === "playout_reconciliation_required")
      return "이전 송출 결과를 확인하지 못했습니다. 현재 출력창과 명령 결과를 확인하세요.";
    if (error.code === "timeline_track_locked")
      return "잠긴 트랙입니다. 트랙 이름 옆 잠금을 해제한 뒤 다시 적용하세요.";
    if (error.code === "native_motion_execution_unsupported")
      return "모션 송출 후보는 저장됐지만 세션 실행은 아직 지원하지 않습니다. 모션 실행 연결이 필요합니다.";
    if (error.code === "resource_in_use")
      return "연결된 자료 또는 실행 중인 송출이 있습니다. 연결된 자료를 먼저 아카이브로 이동하고 송출을 종료해 주세요.";
    if (error.code === "output_client_busy")
      return "현재 출력이나 확인되지 않은 동작이 남아 있습니다. 송출 화면에서 출력을 종료·확인한 뒤 연결을 바꾸세요. 접속 키 재발급은 연결 해제 후 가능합니다.";
    if (error.code === "output_client_unbound")
      return "프로젝트와 리허설 세션을 먼저 연결하세요.";
    if (error.code === "output_binding_mismatch")
      return "선택한 매체·프로젝트·세션·출력 크기가 서로 다릅니다. 최신 목록에서 다시 선택하세요.";
    if (error.code === "output_renderer_address_missing")
      return "서버에 독립 출력 창 주소가 설정되지 않았습니다. 운영 설정의 출력 주소를 확인하세요.";
    if (error.code === "communication_pin_limit")
      return "고정 공지는 최대 3개입니다. 기존 공지의 고정을 해제하거나 새 공지의 고정을 끄고 게시하세요.";
    if (
      error.code === "share_confirmation_required" ||
      error.code === "share_candidate_changed"
    )
      return "제공할 저장본이나 자산 목록이 바뀌었습니다. 자산 목록을 다시 확인하세요.";
    if (error.code === "share_blocked")
      return "전체 공유 허가나 재공유 조건을 확인하세요. 포함 파일은 공간 소유자의 이전 허가가 필요합니다.";
    if (error.code === "playout_urgent_review_stale")
      return "확인 후 프로젝트·원천 자료 또는 출력 상태가 바뀌었습니다. 배치를 다시 확인하세요.";
    if (error.code === "playout_urgent_source_duplicate")
      return "이 큐시트 항목은 선택 시퀀스에 이미 있습니다. 기존 블록이나 대기 항목을 확인하세요.";
    if (error.code === "playout_urgent_no_space")
      return "선택한 위치에 공간이 부족합니다. 다른 블록을 이동하지 않고 대기 상태를 유지합니다.";
    if (error.code === "playout_urgent_integrity")
      return "저장 자료의 버전과 출처를 확인하지 못했습니다. 추가와 배치를 멈추고 서버 상태를 확인하세요.";
    if (error.code === "playout_source_review_stale")
      return "비교 후 큐시트·프로젝트 또는 송출 상태가 바뀌었습니다. 최신 비교를 확인하고 변경을 다시 선택하세요.";
    if (error.code === "playout_source_structural_required")
      return "연결·순서·삭제 변경은 배치를 함께 확인해야 합니다. 현재 프로젝트와 출력은 유지됩니다.";
    if (error.code === "playout_source_structure_parent_missing")
      return "연결할 유지 그래픽이 이 시퀀스에 배치되어 있지 않습니다. 먼저 추가·배치하거나 프로젝트의 기존 연결을 유지하세요.";
    if (error.code === "playout_source_structure_anchor_missing")
      return "새 순서의 앞 항목이 타임라인에 없습니다. 먼저 배치하거나 현재 대기 계획을 유지하세요.";
    if (error.code === "playout_source_structure_children_required")
      return "삭제할 유지 그래픽에 연결된 자식이 남아 있습니다. 자식의 삭제 또는 새 연결을 함께 선택하세요. 자동으로 삭제하지 않습니다.";
    if (error.code === "playout_source_structure_no_space")
      return "확인한 위치가 다른 블록과 겹치거나 유지 부모의 범위를 벗어납니다. 선택 블록의 위치·트랙과 자식 연결을 확인하세요. 다른 배치와 출력은 유지됩니다.";
    if (error.code === "playout_source_structure_order_mismatch")
      return "지정한 위치·트랙의 순서가 선택한 큐시트 순서와 다릅니다. 값 비교의 앞·뒤 항목을 확인해 배치를 지정하거나 프로젝트 순서를 유지하세요.";
    if (error.code === "playout_source_structure_invalid")
      return "선택한 연결·섹션·배치가 서로 맞지 않습니다. 최신 비교에서 관계와 위치를 다시 확인하세요.";
    if (error.code === "playout_source_design_replacement_required")
      return "디자인 교체에는 게시본과 입력 항목 확인이 필요합니다. 현재 프로젝트와 출력은 유지됩니다.";
    if (error.code === "playout_source_design_no_space")
      return "새 게시본의 단계에 필요한 폭이 부족합니다. 블록 간격과 유지 부모의 범위를 조정한 뒤 다시 비교하세요. 다른 블록과 현재 출력은 유지됩니다.";
    if (error.code === "playout_source_design_decisions_required")
      return "게시본 교체와 관련된 모든 입력·단계의 사용할 값을 선택하세요.";
    if (error.code === "usage_invalid")
      return "선택한 입력·사진·단계가 게시본과 맞지 않거나 이용할 수 없습니다. 비교한 값을 다시 확인하세요.";
    if (error.code === "playout_source_integrity")
      return "저장본의 버전이나 출처를 확인할 수 없습니다. 변경 반영을 멈추고 서버 상태를 확인하세요.";
    if (error.status === 401)
      return "세션이 만료되었습니다. 같은 계정으로 다시 로그인하고 저장 상태를 확인하세요.";
    if (error.status === 403)
      return "현재 작업 권한이 없습니다. 권한을 다시 확인하세요.";
    if (error.status === 404)
      return "원본을 찾을 수 없습니다. 보관되었거나 접근 범위가 바뀌었을 수 있습니다.";
    if (error.status === 409)
      return "다른 곳에서 원본이 수정되었습니다. 서버 내용과 내 변경을 비교하세요.";
    if (error.status === 413) return "파일 또는 문서가 허용 크기를 넘었습니다.";
    if (error.status === 415 || error.status === 422)
      return "이 파일을 사용할 수 없습니다. 정적인 PNG·JPEG·WebP 이미지를 선택하세요.";
  }
  return "서버에 연결하지 못했습니다. 현재 작업을 유지하고 다시 시도하세요.";
}

/** Publishing fails for different reasons than saving, so it needs its own wording. */
export function publishMessageFor(error: unknown) {
  if (error instanceof RequestError) {
    if (
      error.code === "publication_confirmation_required" ||
      error.code === "publication_candidate_changed"
    )
      return "게시할 내용이나 자산 범위를 다시 확인한 뒤 게시하세요.";
    if (error.status === 403)
      return "이 작업공간의 게시·자산 사용 권한을 다시 확인하세요.";
    if (error.status === 404)
      return "게시할 초안을 찾을 수 없습니다. 보관되었거나 접근 범위가 바뀌었을 수 있습니다.";
    if (error.status === 409)
      return "게시 기준 초안이 이미 바뀌었습니다. 원본을 다시 불러온 뒤 게시하세요.";
    if (error.status === 422)
      return "원본 구조 또는 자산을 확인해야 합니다. 구조 검사와 자산 목록을 확인한 뒤 다시 게시하세요.";
  }
  return messageFor(error);
}

/** Cuesheet writes fail for different reasons than graphic saves. */
export function cuesheetMessageFor(error: unknown) {
  if (error instanceof RequestError) {
    if (error.code === "cue_ai_not_configured")
      return "서버에 큐시트 AI 서비스가 연결되지 않았습니다. AI 설정을 확인하세요.";
    if (error.code === "cue_ai_busy")
      return "진행 중인 AI 요청이 있거나 호출 한도에 도달했습니다. 요청 결과를 확인한 뒤 다시 실행하세요.";
    if (error.code === "cue_ai_input_invalid")
      return "교정할 문구(1~80개·각 10,000자 이하) 또는 초안의 원고·게시본 선택을 확인하세요.";
    if (error.code === "cue_ai_invalid_response")
      return "AI 응답을 검사하지 못했습니다. 원문을 유지하며 적용하지 않았습니다.";
    if (error.code === "cue_ai_cancelled")
      return "AI 요청을 취소했습니다. 원문을 유지합니다.";
    if (error.code === "cue_ai_request_used")
      return "이 요청은 이미 처리되었거나 중단되었습니다. 요청 결과를 확인한 뒤 새로 실행하세요.";
    if (error.status === 403)
      return "이 작업공간의 큐시트 편집 권한이 없습니다. 조회는 계속할 수 있습니다.";
    if (error.status === 404)
      return "큐시트를 찾을 수 없습니다. 목록에서 다시 선택하세요.";
    if (error.status === 409)
      return "다른 곳에서 큐시트가 수정되었습니다. 다시 불러온 뒤 편집하세요.";
    if (error.status === 422)
      return "게시본과 맞지 않는 항목이 있습니다. 해당 그래픽의 게시 상태를 확인하세요.";
    if (error.status === 400)
      return "항목 구성을 확인하세요. 같은 항목 ID나 잘못된 상위 항목이 있을 수 있습니다.";
  }
  return messageFor(error);
}
