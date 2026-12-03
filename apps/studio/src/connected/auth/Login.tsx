import { ArrowRight, RefreshCw } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import { LanguageSelect } from "../../i18n/LanguageSelect";
import type { SessionState, StudioSession } from "../../services/session";
import { LoginFilm } from "./LoginFilm";
import { Onboarding } from "./Onboarding";

export function Login({
  session,
  state,
  configError,
}: {
  session: StudioSession | null;
  state: SessionState;
  configError: boolean;
}) {
  useLocale();
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState("");
  const [signup, setSignup] = useState(false),
    [confirm, setConfirm] = useState(false);
  const [passwordAgain, setPasswordAgain] = useState(""),
    [otp, setOtp] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");

  useEffect(() => {
    if (state.phase === "ready" || state.phase === "reauth") {
      setSignup(false);
      setConfirm(false);
      setPassword("");
      setPasswordAgain("");
      setOtp("");
    }
  }, [state.phase]);

  // 1단계: 로그인 직후 활성 작업공간이 있으면 불필요한 직종·공간 선택 화면을 건너뛰고 즉시 진입합니다.
  const firstActiveWorkspace =
    state.phase === "ready" && !state.access?.suspended
      ? state.access?.workspaces.find((w) => !w.state || w.state === "active")
      : undefined;

  useEffect(() => {
    if (!firstActiveWorkspace) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("manage") === "1") return;
    window.location.replace(
      `/dashboard/?workspace=${encodeURIComponent(firstActiveWorkspace.id)}`,
    );
  }, [firstActiveWorkspace]);

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch {
      setError(
        signup
          ? "가입 정보 또는 인증 코드를 확인해 주세요. 이미 가입했다면 로그인해 주세요."
          : "로그인 정보와 연결 상태를 확인해 주세요.",
      );
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!session) return;
    if (signup && !confirm && password !== passwordAgain) {
      setError("비밀번호가 일치하지 않습니다.");
      return;
    }
    void run(async () => {
      if (signup && confirm) await session.confirmSignUp(email, otp);
      else if (signup) {
        const result = await session.signUp(email, password);
        setPassword("");
        setPasswordAgain("");
        setConfirm(result === "confirmation-required");
      } else {
        await session.signIn(email, password);
        setPassword("");
      }
    });
  };

  const manualManage =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("manage") === "1";
  const redirecting = !!firstActiveWorkspace && !manualManage;

  const heading =
    state.phase === "ready"
      ? redirecting
        ? tr("스튜디오로 이동 중")
        : tr("첫 작업공간 시작")
      : state.phase === "reauth"
        ? tr("다시 로그인")
        : signup
          ? tr("새 계정 만들기")
          : tr("로그인");

  const subtitle =
    state.phase === "ready"
      ? redirecting
        ? tr("연결된 작업공간을 열고 있습니다.")
        : tr(
            "작업공간 이름만 입력하면 바로 시작할 수 있습니다. 직종과 팀 설정은 나중에 설정에서 언제든 바꿀 수 있습니다.",
          )
      : state.phase === "reauth"
        ? tr("세션이 만료되었습니다. 계속하려면 다시 로그인하세요.")
        : signup
          ? confirm
            ? tr("이메일로 받은 가입 인증 코드를 입력하세요.")
            : tr("이메일과 비밀번호로 바로 시작하세요.")
          : tr("계정으로 로그인해 작업공간을 엽니다.");

  return (
    <main className="connected-login">
      <LoginFilm />

      <div className="login-auth">
        <div className="login-auth-top">
          <div className="login-auth-mobile-brand">
            <span className="brand-mark" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <strong>
              WebCG<span className="brand-version">STUDIO</span>
            </strong>
          </div>
          <LanguageSelect />
        </div>

        <div className="login-auth-body">
          <div className="login-auth-header">
            <h1>{heading}</h1>
            <p>{subtitle}</p>
          </div>

          <section className="connected-login-card">
            {!session ? (
              <p role="alert">
                {configError
                  ? tr("인증 설정을 확인해 주세요.")
                  : tr("서버 연결 설정이 필요합니다.")}
              </p>
            ) : state.phase === "checking" ? (
              <p role="status" className="login-redirect-status">
                {tr("계정과 작업공간을 확인하고 있습니다.")}
              </p>
            ) : state.phase === "ready" ? (
              redirecting ? (
                <p role="status" className="login-redirect-status">
                  {tr("‘{{value0}}’ 작업공간으로 바로 입장합니다…", {
                    value0:
                      firstActiveWorkspace.name ?? firstActiveWorkspace.id,
                  })}
                </p>
              ) : null
            ) : state.phase === "unavailable" ? (
              <>
                <p role="alert">
                  {tr("서버에서 접근 권한을 확인하지 못했습니다.")}
                </p>
                <Button
                  onClick={() => void run(() => session.retry())}
                  disabled={busy}
                >
                  <RefreshCw size={16} />
                  {tr("다시 확인")}
                </Button>
              </>
            ) : (
              <form onSubmit={submit}>
                <label htmlFor="login-email">
                  {tr("이메일")}
                  <Input
                    id="login-email"
                    aria-label={tr("이메일")}
                    disabled={busy || confirm}
                    type="email"
                    autoComplete="username"
                    required
                    placeholder="name@studio.tv"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </label>
                {confirm ? (
                  <label htmlFor="signup-otp">
                    {tr("가입 인증 코드")}
                    <Input
                      id="signup-otp"
                      required
                      autoComplete="one-time-code"
                      value={otp}
                      disabled={busy}
                      onChange={(e) => setOtp(e.target.value)}
                    />
                  </label>
                ) : (
                  <>
                    <label htmlFor="login-password">
                      {tr("비밀번호")}
                      <Input
                        id="login-password"
                        aria-label={tr("비밀번호")}
                        type="password"
                        autoComplete={
                          signup ? "new-password" : "current-password"
                        }
                        required
                        minLength={signup ? 12 : undefined}
                        value={password}
                        disabled={busy}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                    </label>
                    {signup && (
                      <label htmlFor="signup-confirm">
                        {tr("비밀번호 확인")}
                        <Input
                          id="signup-confirm"
                          type="password"
                          autoComplete="new-password"
                          required
                          minLength={12}
                          value={passwordAgain}
                          disabled={busy}
                          onChange={(e) => setPasswordAgain(e.target.value)}
                        />
                        <small>{tr("12자 이상 입력해 주세요.")}</small>
                      </label>
                    )}
                  </>
                )}
                <Button type="submit" disabled={busy}>
                  {busy
                    ? tr("확인 중…")
                    : signup
                      ? confirm
                        ? tr("가입 인증")
                        : tr("계정 만들기")
                      : tr("로그인")}
                  <ArrowRight size={16} />
                </Button>
                {state.phase !== "reauth" && (
                  <div className="login-auth-switch">
                    <span>
                      {signup
                        ? tr("이미 계정이 있으신가요?")
                        : tr("처음 오셨나요?")}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        setSignup(!signup);
                        setConfirm(false);
                        setPassword("");
                        setPasswordAgain("");
                        setOtp("");
                        setError("");
                      }}
                    >
                      {signup ? tr("로그인으로 돌아가기") : tr("새 계정 가입")}
                    </Button>
                  </div>
                )}
              </form>
            )}

            {session && state.ownerId && !redirecting && (
              <div
                hidden={state.phase !== "ready"}
                inert={state.phase !== "ready"}
              >
                <Onboarding
                  key={state.ownerId}
                  variant={manualManage ? "settings" : "first-run"}
                  session={session}
                  owner={state.ownerId}
                  access={state.access}
                  accountLabel={state.accountLabel}
                />
              </div>
            )}
            {error && <p role="alert">{tr(error)}</p>}
          </section>
        </div>

        <footer className="login-auth-foot">
          <span>WebCg-k · Apache-2.0</span>
          <span>{tr("데스크탑 방송 그래픽 스튜디오")}</span>
        </footer>
      </div>
    </main>
  );
}
