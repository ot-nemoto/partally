import type { AdminMeResponse } from "@partally/shared";
import { useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
// ADMIN と見出し（PageTitle）の英字の書体。同じオリジンから配信し（外部への通信で表示を待たせない）、
// 管理画面を開いたときだけ読み込む。読み込むまでは system-ui で表示する
import "@fontsource/righteous/latin-400.css";
import { api } from "../../api";
import { useHeightVar } from "../../hooks/useHeightVar";
import { LanguageSwitch, useT } from "../../i18n";

/** 管理画面の共通レイアウト。未ログインならログイン画面へ送る */
export function AdminLayout() {
  const navigate = useNavigate();
  const t = useT();
  const [me, setMe] = useState<AdminMeResponse>();
  const ready = me !== undefined;

  useEffect(() => {
    api<AdminMeResponse>("GET", "/admin/me")
      .then(setMe)
      .catch(() => navigate("/admin/login", { replace: true }));
  }, [navigate]);

  async function logout() {
    await api("POST", "/admin/logout").catch(() => undefined);
    navigate("/admin/login", { replace: true });
  }

  // 固定したヘッダーの高さを CSS 変数にし、その下に固定する行（Settings の保存・推移の再生）の位置を合わせる
  const headerRef = useRef<HTMLElement>(null);
  useHeightVar(headerRef, "--admin-header-height", ready);

  // デプロイの途中で、まだ前の版の API が admin の無い応答を返しても、画面を壊さない
  const primary = me?.admin?.role === "primary";

  if (!ready) return <main className="page muted">{t("読み込み中…", "Loading…")}</main>;

  return (
    <div className="admin">
      {/*
        ヘッダーはスクロールしても画面の上に残す。スマホ幅ではメニューを下の段に分け、固定するのは上の段だけにする
        （メニューはどちらか一方だけが表示され、もう一方は読み上げからも外れる）
      */}
      <header className="admin-header" ref={headerRef}>
        <strong className="admin-brand gradient-title" lang="en">
          ADMIN
        </strong>
        <AdminNav className="admin-nav-inline" primary={primary} />
        <LanguageSwitch className="admin-lang admin-lang-inline" />
        <button type="button" className="link" onClick={logout}>
          {t("ログアウト", "Log out")}
        </button>
      </header>
      <AdminNav className="admin-nav-below" primary={primary} />
      {/* スマホ幅では、言語の切り替えをメニューの下に置く（ヘッダーの 1 段目に収まらないため） */}
      <div className="admin-lang-row">
        <LanguageSwitch className="admin-lang" />
      </div>
      <main className="admin-main">
        <Outlet />
      </main>
    </div>
  );
}

/** primary: 管理者の登録・削除は、プライマリー管理者にだけ見せる（#502） */
function AdminNav({ className, primary }: { className: string; primary: boolean }) {
  return (
    <nav className={`admin-nav ${className}`} lang="en">
      <NavLink to="/admin/tokens">QR</NavLink>
      <NavLink to="/admin/users">User</NavLink>
      <NavLink to="/admin/ranking">Ranking</NavLink>
      <NavLink to="/admin/trend">Trend</NavLink>
      <NavLink to="/admin/result">Result</NavLink>
      <NavLink to="/admin/photos">Photo</NavLink>
      <NavLink to="/admin/games">Game</NavLink>
      <NavLink to="/admin/prizes">Prize</NavLink>
      <NavLink to="/admin/schedule">Schedule</NavLink>
      <NavLink to="/admin/settings">Setting</NavLink>
      <NavLink to="/admin/data">Data</NavLink>
      {primary && <NavLink to="/admin/admins">Admin</NavLink>}
    </nav>
  );
}
