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
  return (
    <main className="connected-login">
      <div className="login-auth">
        <LanguageSelect />
        <div className="brand">
          <span className="brand-mark">
            <span />
            <span />
            <span />
          </span>
          <strong>
            WebCG<span className="brand-version">STUDIO</span>
          </strong>
        </div>
        <p className="login-tagline">
          {tr("큐시트부터 송출까지,")}
          <br />
          {tr("방송 그래픽을 한 작업공간에서.")}
        </p>
        <section className="panel connected-login-card">
          <h1>
            {state.phase === "ready"
              ? tr("워크스페이스 확인")
              : state.phase === "reauth"
                ? tr("다시 로그인")
                : signup
                  ? tr("회원가입")
                  : tr("로그인")}
          </h1>
          {!session ? (
            <p role="alert">
              {configError
                ? tr("인증 설정을 확인해 주세요.")
                : tr("서버 연결 설정이 필요합니다.")}
            </p>
          ) : state.phase === "checking" ? (
            <p role="status">{tr("계정과 작업공간을 확인하고 있습니다.")}</p>
          ) : state.phase === "ready" ? null : state.phase === "unavailable" ? (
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
              {signup && (
                <p>
                  {confirm
                    ? tr(
                        "이메일로 받은 가입 인증 코드를 입력해 주세요. 인증이 끝나야 공간을 설정할 수 있습니다.",
                      )
                    : tr("계정을 만든 뒤 작업공간과 직종을 설정합니다.")}
                </p>
              )}
              <label htmlFor="login-email">
                {tr("이메일")}
                <Input
                  id="login-email"
                  aria-label={tr("이메일")}
                  disabled={busy || confirm}
                  type="email"
                  autoComplete="username"
                  required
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
                <Button
                  type="button"
                  variant="ghost"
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
              )}
            </form>
          )}
          {session && state.ownerId && (
            <div
              hidden={state.phase !== "ready"}
              inert={state.phase !== "ready"}
            >
              <Onboarding
                key={state.ownerId}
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
      <LoginFilm />
    </main>
  );
}
