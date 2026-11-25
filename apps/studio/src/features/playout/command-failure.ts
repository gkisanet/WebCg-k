import type { PlayoutExecutionCommand } from "@webcg/contracts";
import { formatLocale, tr } from "../../i18n";

type Explanation = { reason: string; hint?: string };

const actionNames: Record<PlayoutExecutionCommand["action"]["kind"], string> = {
  take: "TAKE",
  position: "화면 적용",
  out: "OUT",
  next: "NEXT",
  "html-control": "HTML 조작",
  whiteboard: "판서 출력",
  update: "현재 출력 반영",
  cut: "송출중단",
};

const reconnect =
  "출력 창이 열려 있는지 확인하고, 닫혔으면 출력 창을 다시 여세요.";

/** Server and renderer `reason` values; the renderer detail refines render failures. */
const reasons: Record<string, Explanation> = {
  render_failed: {
    get reason() {
      return tr("출력 창이 그래픽을 준비하지 못했습니다.");
    },
  },
  asset_failed: {
    get reason() {
      return tr("출력 창이 사진·서체 파일을 불러오지 못했습니다.");
    },
  },
  commit_failed: {
    get reason() {
      return tr("출력 창이 준비한 화면으로 전환하지 못했습니다.");
    },
    get hint() {
      return tr("출력 연결을 복원한 뒤 다시 시도하세요.");
    },
  },
  output_invalid: {
    get reason() {
      return tr("출력 화면이 초기화되어 명령을 중단했습니다.");
    },
    get hint() {
      return tr("출력 연결을 복원한 뒤 다시 시도하세요.");
    },
  },
  expired: {
    get reason() {
      return tr("그래픽을 준비하는 동안 명령 유효 시간이 지났습니다.");
    },
    get hint() {
      return tr("플레이헤드 위치를 확인하고 다시 송출하세요.");
    },
  },
  expired_or_fenced: {
    get reason() {
      return tr(
        "출력 창이 유효 시간 안에 명령을 처리하지 못했거나 조작권·자격이 바뀌었습니다.",
      );
    },
    hint: reconnect,
  },
  lease_changed: {
    get reason() {
      return tr("조작권이 바뀌어 명령을 취소했습니다.");
    },
  },
  renderer_restarted: {
    get reason() {
      return tr("출력 창이 다시 연결되어 이전 명령을 취소했습니다.");
    },
  },
  superseded_by_cut: {
    get reason() {
      return tr("송출중단으로 명령을 취소했습니다.");
    },
  },
  superseded_by_command: {
    get reason() {
      return tr("새 송출 명령으로 대체되었습니다.");
    },
  },
  not_applied: {
    get reason() {
      return tr("출력 창을 확인한 결과 명령이 화면에 반영되지 않았습니다.");
    },
  },
};

/** Renderer preparation diagnostics, see `@webcg/scene` image/layout errors. */
const details: Record<string, Explanation> = {
  image_resolution_insufficient: {
    get reason() {
      return tr(
        "사진 해상도가 출력 크기보다 작습니다. 송출 화면은 사진을 늘려서 내보내지 않습니다.",
      );
    },
    get hint() {
      return tr("더 큰 사진으로 바꾸거나 그래픽에서 사진 칸을 줄이세요.");
    },
  },
  image_fetch_failed: {
    get reason() {
      return tr("사진 파일을 불러오지 못했습니다.");
    },
    get hint() {
      return tr("사진이 삭제되었거나 서버 연결이 끊겼는지 확인하세요.");
    },
  },
  image_decode_failed: {
    get reason() {
      return tr(
        "사진 파일을 읽지 못했습니다. 파일이 손상되었거나 지원하지 않는 형식입니다.",
      );
    },
  },
  image_hash_mismatch: {
    get reason() {
      return tr("사진 파일이 등록된 정보와 다릅니다.");
    },
  },
  image_dimensions_mismatch: {
    get reason() {
      return tr("사진 크기가 등록된 정보와 다릅니다.");
    },
  },
  image_source_missing: {
    get reason() {
      return tr("그래픽에 사용할 사진이 없습니다.");
    },
  },
  image_variant_missing: {
    get reason() {
      return tr("그래픽에 사용할 사진이 없습니다.");
    },
  },
  image_geometry_invalid: {
    get reason() {
      return tr("사진 배치 값이 올바르지 않습니다.");
    },
  },
  image_budget_exceeded: {
    get reason() {
      return tr("한 화면에서 처리할 수 있는 사진 크기를 넘었습니다.");
    },
    get hint() {
      return tr("동시에 송출하는 그래픽이나 큰 사진을 줄이세요.");
    },
  },
  render_budget_exceeded: {
    get reason() {
      return tr("한 화면에서 처리할 수 있는 크기를 넘었습니다.");
    },
    get hint() {
      return tr("동시에 송출하는 그래픽이나 큰 사진을 줄이세요.");
    },
  },
  output_render_budget_exceeded: {
    get reason() {
      return tr("한 화면에서 처리할 수 있는 크기를 넘었습니다.");
    },
    get hint() {
      return tr("동시에 송출하는 그래픽이나 큰 사진을 줄이세요.");
    },
  },
  layout_overflow: {
    get reason() {
      return tr("문구가 정해진 칸을 넘칩니다.");
    },
    get hint() {
      return tr("문구를 줄이거나 글자 크기를 조정하세요.");
    },
  },
  layout_cycle: {
    get reason() {
      return tr("자동 배치 규칙이 서로 맞물려 계산할 수 없습니다.");
    },
  },
  unsupported_effect: {
    get reason() {
      return tr("출력에서 지원하지 않는 효과가 있습니다.");
    },
  },
  output_profile_mismatch: {
    get reason() {
      return tr("출력 크기(HD/UHD) 설정이 맞지 않습니다.");
    },
  },
};

function detailText(code: string, message: string | undefined) {
  if (!message) return `세부 코드: ${code}`;
  // Scene image diagnostics carry fractional output-scale pixels.
  const pixels = /요구 ([\d.]+)×([\d.]+), crop ([\d.]+)×([\d.]+)/.exec(message);
  if (!pixels) return message;
  const [, needWidth, needHeight, haveWidth, haveHeight] = pixels.map((value) =>
    Number(value),
  );
  return `필요 ${Math.ceil(needWidth ?? 0)}×${Math.ceil(needHeight ?? 0)}px · 사진 영역 ${Math.floor(haveWidth ?? 0)}×${Math.floor(haveHeight ?? 0)}px`;
}

function targetTitle(command: PlayoutExecutionCommand) {
  const action = command.action;
  const blockId =
    action.kind === "take" || action.kind === "update"
      ? action.targetBlockId
      : action.kind === "cut" ||
          action.kind === "position" ||
          action.kind === "whiteboard"
        ? undefined
        : action.blockId;
  return command.snapshot.layers.find((layer) => layer.block.id === blockId)
    ?.block.usage.title;
}

/** Explains a finished command that did not reach PGM; other states have nothing to explain. */
export function describeCommandFailure(command: PlayoutExecutionCommand) {
  if (
    (command.status !== "failed" && command.status !== "unconfirmed") ||
    command.reason === "superseded_by_command"
  )
    return null;
  const known: Explanation = reasons[command.reason ?? ""] ?? {
    get reason() {
      return tr("명령이 완료되지 않았습니다.");
    },
  };
  const refined = command.detail ? details[command.detail.code] : undefined;
  const outcome =
    command.status === "failed"
      ? null
      : command.readyAtMs === null
        ? "화면에는 반영되지 않았습니다."
        : "화면 반영 여부를 확인하지 못했습니다. 출력 연결을 복원하고 결과를 확인하세요.";
  const at = command.failedAtMs ?? command.appliedAtMs ?? command.acceptedAtMs;
  return {
    title:
      command.status === "failed" ? "명령 실패 이유" : "적용 확인 불가 이유",
    summary: [
      actionNames[command.action.kind],
      targetTitle(command),
      new Date(at).toLocaleTimeString(formatLocale()),
    ]
      .filter(Boolean)
      .join(" · "),
    reason: refined?.reason ?? known.reason,
    detail: command.detail
      ? detailText(command.detail.code, command.detail.message)
      : null,
    outcome,
    hint: refined?.hint ?? known.hint ?? null,
  };
}
