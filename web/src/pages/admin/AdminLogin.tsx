// タイトルに管理画面の見出しと同じ英字の書体を使う（ログイン前は管理画面の共通レイアウトを通らないため、ここでも読み込む）
import "@fontsource/righteous/latin-400.css";
import type { AdminCodeResponse, AdminLoginMethodsResponse } from "@partally/shared";
import { type FormEvent, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError, api, errorMessage } from "../../api";
import { LanguageSwitch, useT } from "../../i18n";

/** password: 共有のパスワード / email: パスコードを送るアドレス / code: 届いたパスコード（#502） */
type Step = { kind: "password" } | { kind: "email" } | { kind: "code"; challenge: string };

export function AdminLogin() {
  const navigate = useNavigate();
  const t = useT();
  const [mail, setMail] = useState(false);
  const [step, setStep] = useState<Step>({ kind: "password" });
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  // 読めなくても、パスワードでは入れる
  useEffect(() => {
    api<AdminLoginMethodsResponse>("GET", "/admin/login")
      .then((res) => setMail(res.mail))
      .catch(() => undefined);
  }, []);

  function goTo(next: Step) {
    setError(undefined);
    setCode("");
    setStep(next);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(undefined);
    try {
      if (step.kind === "email") {
        const { challenge } = await api<AdminCodeResponse>("POST", "/admin/login/code", { email });
        goTo({ kind: "code", challenge });
        return;
      }
      if (step.kind === "code") await api("POST", "/admin/login/verify", { challenge: step.challenge, code });
      else await api("POST", "/admin/login", { password });
      navigate("/admin/users", { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === "login_code_expired") goTo({ kind: "email" });
      setError(
        err instanceof ApiError && err.code === "unauthorized"
          ? t("パスワードが違います。", "Wrong password.")
          : errorMessage(err),
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="page">
      <div className="lang-row">
        <LanguageSwitch />
      </div>
      <form className="card admin-login" onSubmit={onSubmit} aria-label={t("管理者ログイン", "Admin login")}>
        <h1 className="guest-title admin-login-title">
          <span className="gradient-title" lang="en">
            partally
          </span>
          <span className="admin-login-sub gradient-title" lang="en">
            admin
          </span>
        </h1>
        {step.kind === "password" && (
          <>
            <p className="muted small admin-login-note">
              {t("管理者のパスワードを入れてください。", "Enter the admin password.")}
            </p>
            <label className="field">
              <span>{t("パスワード", "Password")}</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                required
              />
            </label>
          </>
        )}
        {step.kind === "email" && (
          <>
            <p className="muted small admin-login-note">
              {t(
                "登録されたメールアドレスに、パスコードを送ります。",
                "We’ll send a passcode to your registered email address.",
              )}
            </p>
            <label className="field">
              <span>{t("メールアドレス", "Email address")}</span>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                required
              />
            </label>
          </>
        )}
        {step.kind === "code" && (
          <>
            <p className="muted small admin-login-note">
              {t(
                `${email} が登録されていれば、パスコードを送りました。10 分以内に入れてください。`,
                `If ${email} is registered, a passcode is on its way. Enter it within 10 minutes.`,
              )}
            </p>
            <label className="field">
              <span>{t("パスコード", "Passcode")}</span>
              <input
                // 前の段の入力欄を使い回さず、新しい欄として出す
                key="code"
                inputMode="numeric"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoComplete="one-time-code"
                required
              />
            </label>
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="primary" disabled={submitting}>
          {step.kind === "email" ? t("パスコードを送る", "Send passcode") : t("ログイン", "Log in")}
        </button>
        {step.kind === "code" && (
          <button type="button" className="link" disabled={submitting} onClick={() => goTo({ kind: "email" })}>
            {t("メールアドレスを入れ直す", "Use another email address")}
          </button>
        )}
        {mail && (
          <button
            type="button"
            className="link"
            disabled={submitting}
            onClick={() => goTo({ kind: step.kind === "password" ? "email" : "password" })}
          >
            {step.kind === "password"
              ? t("メールのパスコードでログイン", "Log in with an email passcode")
              : t("パスワードでログイン", "Log in with the password")}
          </button>
        )}
      </form>
    </main>
  );
}
