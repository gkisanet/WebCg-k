import { Pause, Play } from "lucide-react";
import { type CSSProperties, useEffect, useState } from "react";
import { tr, useLocale } from "../../i18n";
import "./login-film.css";

type Shot = { src: string; alt: string; caption: string };
type Accent = "onair" | "cue" | "pointer" | "tally";
type Scene = {
  id: string;
  label: string;
  duration: number;
  eyebrow: string;
  title: [string, string];
  body: string;
  note?: string;
  pills?: string[];
  shots: Shot[];
  tilt: "left" | "right";
  accent?: Accent;
  pointer?: string;
};

/** WebCG screens captured at 2x from the reference mode (example data,
 * `dev:v2:reference`) and stored in `public/landing/`. The user preferred
 * these to the sparse local workspace (2026-10-07); keep alt text and
 * captions in sync when replacing a file. */
const shot = (name: string, alt: string, caption: string): Shot => ({
  src: `/landing/${name}.webp`,
  alt,
  caption,
});
const dashboard = shot(
  "dashboard",
  "지금 방송 중인 송출 프로젝트와 내 작업, 방송 예정을 보여주는 대시보드",
  "대시보드 · 오늘의 방송과 이어갈 작업",
);
const cuesheet = shot(
  "cuesheet",
  "회차별 그래픽 준비 상태와 적용 디자인 테마를 보여주는 큐시트 목록",
  "큐시트 · 회차별 그래픽 준비 상태",
);
const editor = shot(
  "graphic-editor",
  "레이어·캔버스·속성 패널과 애니메이션 단계가 보이는 그래픽 에디터",
  "그래픽 에디터 · 레이어·서체·색·모션",
);
const library = shot(
  "library",
  "썸네일로 정리된 그래픽 묶음 목록",
  "그래픽 묶음 · 함께 쓰는 그래픽 구성",
);
const fonts = shot(
  "fonts",
  "서체별 견본과 분류를 보여주는 폰트 목록",
  "폰트 · 서체 견본과 이용 정보",
);
const playout = shot(
  "playout",
  "송출 상태와 연결 화면 미리보기가 보이는 송출 프로젝트 목록",
  "송출 프로젝트 · 준비 상태와 화면 미리보기",
);

const scenes: Scene[] = [
  {
    id: "intro",
    get label() {
      return tr("소개");
    },
    duration: 6200,
    eyebrow: "Broadcast graphics, on cue",
    title: ["모든 그래픽을", "제때, 제자리에."],
    body: "큐시트 작성부터 그래픽 제작, 리허설과 송출까지. 방송 그래픽의 흐름을 하나의 작업공간에서 잇습니다.",
    note: "WebCG 화면 · 예시 데이터",
    shots: [dashboard],
    tilt: "left",
    accent: "onair",
  },
  {
    id: "reel",
    get label() {
      return tr("화면 둘러보기");
    },
    duration: 9000,
    eyebrow: "01 · See WebCG in use",
    title: ["방송 준비가", "한 화면에 모입니다."],
    body: "대시보드, 큐시트, 그래픽 에디터, 라이브러리, 송출까지. 예시 데이터로 채운 WebCG 화면입니다.",
    note: "WebCG 화면 · 예시 데이터",
    shots: [dashboard, cuesheet, editor, library, fonts, playout],
    tilt: "left",
  },
  {
    id: "cuesheet",
    get label() {
      return tr("큐시트");
    },
    duration: 6000,
    eyebrow: "02 · Build the rundown",
    title: ["순서를 정하면", "그래픽이 따라옵니다."],
    body: "섹션을 나누고 라이브러리의 그래픽을 담아 문구를 입력합니다. 입력한 문구는 바로 미리보기로 확인합니다.",
    shots: [cuesheet],
    tilt: "right",
    accent: "cue",
  },
  {
    id: "editor",
    get label() {
      return tr("그래픽 에디터");
    },
    duration: 6000,
    eyebrow: "03 · Design on the grid",
    title: ["레이어를 고르고", "문구와 색을 다듬습니다."],
    body: "그리드 가이드 위에서 배치·서체·색·모션을 조정합니다. 제작 화면의 좌표가 송출 화면까지 그대로 이어집니다.",
    shots: [editor],
    tilt: "left",
    accent: "pointer",
    get pointer() {
      return tr("레이어 선택 · 문구 수정");
    },
  },
  {
    id: "library",
    get label() {
      return tr("라이브러리");
    },
    duration: 6000,
    eyebrow: "04 · Share the library",
    title: ["원본과 서체를", "함께 쓰는 라이브러리."],
    body: "그래픽 원본, HTML 그래픽, 그래픽 묶음, 폰트와 이미지 자산을 작업공간에서 함께 관리합니다.",
    pills: ["그래픽 원본", "HTML 그래픽", "그래픽 묶음", "폰트", "이미지"],
    shots: [library],
    tilt: "right",
  },
  {
    id: "playout",
    get label() {
      return tr("송출");
    },
    duration: 6200,
    eyebrow: "05 · Go to air",
    title: ["리허설에서", "온에어까지."],
    body: "송출 프로젝트에서 준비 상태와 출력 대상을 확인하고, PVW로 미리 본 뒤 PGM으로 내보냅니다.",
    shots: [playout],
    tilt: "left",
    accent: "tally",
  },
  {
    id: "finale",
    get label() {
      return tr("마무리");
    },
    duration: 6400,
    eyebrow: "WebCG Studio",
    title: ["방송 그래픽을 위한", "하나의 작업공간."],
    body: "큐시트와 그래픽, 자산과 송출, 그리고 그 사이의 소통까지.",
    pills: [
      "큐시트·섹션",
      "그래픽 에디터",
      "HTML 그래픽",
      "폰트·자산",
      "검토·소통",
      "리허설·송출",
    ],
    shots: [],
    tilt: "left",
  },
];

function useReducedMotion() {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const sync = () => setReduced(media.matches);
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  return reduced;
}

/** Product film behind the sign-in card: chapters of WebCG screens on a
 * slowly drifting stage. It never takes focus from the sign-in form. */
export function LoginFilm() {
  useLocale();
  const reduced = useReducedMotion();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(reduced);
  const [shotIndex, setShotIndex] = useState(0);
  // Load each chapter's screens when it is about to play, not all at once.
  const [loaded, setLoaded] = useState(() => new Set([0, 1]));
  useEffect(() => setPaused(reduced), [reduced]);
  useEffect(() => {
    setShotIndex(0);
    setLoaded((current) =>
      current.has(index + 1) || index + 1 >= scenes.length
        ? current
        : new Set([...current, index + 1]),
    );
  }, [index]);
  useEffect(() => {
    const scene = scenes[index];
    const count = scene?.shots.length ?? 0;
    if (paused || !scene || count < 2) return;
    const timer = setInterval(
      () => setShotIndex((current) => (current + 1) % count),
      scene.duration / count,
    );
    return () => clearInterval(timer);
  }, [index, paused]);
  const show = (next: number) => {
    const target = (next + scenes.length) % scenes.length;
    setLoaded((current) =>
      current.has(target) ? current : new Set([...current, target]),
    );
    setIndex(target);
  };
  return (
    <section
      className="login-film"
      aria-label={tr("WebCG 제품 소개")}
      data-paused={paused || undefined}
    >
      <div className="film-backdrop" aria-hidden="true" />
      <div className="film-topline" aria-hidden="true">
        <strong className="film-topline-brand">WebCG Studio</strong>
        <span>Broadcast graphics workspace · 2026</span>
      </div>
      {scenes.map((s, i) => (
        <div
          key={s.id}
          className="film-scene"
          data-scene={s.id}
          data-tilt={s.tilt}
          data-active={i === index || undefined}
          aria-hidden={i !== index}
        >
          <div className="film-copy">
            {s.id === "finale" && <FilmMark />}
            <p className="film-eyebrow">{tr(s.eyebrow)}</p>
            <h2 className="film-title">
              <span className="film-title-line">{tr(s.title[0])}</span>
              <span className="film-title-line">{tr(s.title[1])}</span>
            </h2>
            <p className="film-body">{tr(s.body)}</p>
            {s.pills && (
              <ul className="film-pills">
                {s.pills.map((pill) => (
                  <li key={pill} className="film-pill">
                    {tr(pill)}
                  </li>
                ))}
              </ul>
            )}
            {s.note && <p className="film-note">{tr(s.note)}</p>}
          </div>
          {s.shots.length > 0 && (
            <div className="film-stage">
              <div className="film-shell">
                {loaded.has(i) &&
                  s.shots.map((shot, n) => (
                    <figure
                      key={shot.src}
                      className="film-shot"
                      data-active={
                        n === (i === index ? shotIndex : 0) || undefined
                      }
                    >
                      <img
                        className="film-shot-image"
                        src={shot.src}
                        alt={tr(shot.alt)}
                        decoding="async"
                        draggable={false}
                      />
                      {s.shots.length > 1 && (
                        <figcaption className="film-shot-caption">
                          {tr(shot.caption)}
                        </figcaption>
                      )}
                    </figure>
                  ))}
              </div>
              {s.accent && <FilmAccent accent={s.accent} label={s.pointer} />}
              <span className="film-tag" aria-hidden="true">
                {tr("WebCG 예시 화면")}
              </span>
            </div>
          )}
        </div>
      ))}
      <div className="film-shade" aria-hidden="true" />
      <div className="film-controls">
        <button
          type="button"
          className="film-toggle"
          aria-label={paused ? tr("소개 재생") : tr("소개 일시정지")}
          title={paused ? tr("소개 재생") : tr("소개 일시정지")}
          onClick={() => setPaused(!paused)}
        >
          {paused ? <Play size={14} /> : <Pause size={14} />}
        </button>
        <ol className="film-progress">
          {scenes.map((s, i) => (
            <li key={s.id} className="film-progress-item">
              <button
                type="button"
                className="film-progress-step"
                aria-label={`${i + 1}. ${tr(s.label)}`}
                aria-current={i === index ? "step" : undefined}
                data-done={i < index || undefined}
                onClick={() => show(i)}
              >
                <i
                  key={i === index ? `play-${index}` : "idle"}
                  className="film-progress-fill"
                  style={
                    i === index
                      ? ({
                          "--film-duration": `${s.duration}ms`,
                        } as CSSProperties)
                      : undefined
                  }
                  onAnimationEnd={
                    i === index ? () => show(index + 1) : undefined
                  }
                />
              </button>
            </li>
          ))}
        </ol>
        <span className="film-counter" aria-hidden="true">
          {String(index + 1).padStart(2, "0")} /{" "}
          {String(scenes.length).padStart(2, "0")}
        </span>
      </div>
    </section>
  );
}

function FilmMark() {
  useLocale();
  return (
    <span className="film-mark" aria-hidden="true">
      <span className="film-mark-bar" />
      <span className="film-mark-bar" />
      <span className="film-mark-bar" />
    </span>
  );
}

function FilmAccent({ accent, label }: { accent: Accent; label?: string }) {
  useLocale();
  if (accent === "onair")
    return (
      <div className="film-monitor" aria-hidden="true">
        <div className="film-monitor-screen">
          <span className="film-onair">ON AIR</span>
          <span className="film-timecode">
            00:12:
            <b className="film-tc-sec" />:<b className="film-tc-frame" />
          </span>
          <div className="film-lower-third">
            <span className="film-lower-third-tag">HEADLINE</span>
            <strong className="film-lower-third-text">
              {tr("오늘의 주요 소식을 전합니다")}
            </strong>
          </div>
        </div>
        <p className="film-monitor-meta">PGM · 1920 × 1080</p>
      </div>
    );
  if (accent === "cue")
    return (
      <div className="film-cue-card" aria-hidden="true">
        <p className="film-cue-head">
          {tr("섹션 ")}
          <b className="film-cue-section">{tr("오프닝")}</b>
        </p>
        <ol className="film-cue-list">
          <li className="film-cue-item">
            <i className="film-cue-dot" />
            {tr("헤드라인 · 두 줄 자막")}
          </li>
          <li className="film-cue-item">
            <i className="film-cue-dot" />
            {tr("인터뷰 · 이름 자막")}
          </li>
          <li className="film-cue-item" data-typing>
            <i className="film-cue-dot" />
            <span className="film-cue-text">
              {tr("오늘의 주요 소식을 전합니다")}
            </span>
          </li>
        </ol>
      </div>
    );
  if (accent === "pointer")
    return (
      <span className="film-pointer" aria-hidden="true">
        <span className="film-pointer-label">{label}</span>
      </span>
    );
  return (
    <div className="film-tally" aria-hidden="true">
      <p className="film-tally-row">
        <span className="film-tally-bus">PVW</span>
        <b className="film-tally-name">{tr("인터뷰 · 이름 자막")}</b>
      </p>
      <p className="film-tally-row" data-live>
        <span className="film-tally-bus">PGM</span>
        <b className="film-tally-name">{tr("헤드라인 · 두 줄 자막")}</b>
      </p>
      <div className="film-tally-actions">
        <span className="film-tally-key">CUT</span>
        <span className="film-tally-key" data-take>
          TAKE
        </span>
      </div>
    </div>
  );
}
