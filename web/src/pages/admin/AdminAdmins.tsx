import type { AdminDto, AdminsResponse } from "@partally/shared";
import { type FormEvent, useEffect, useState } from "react";
import { api, errorMessage } from "../../api";
import { confirmDialog } from "../../components/ConfirmDialog";
import { PageTitle } from "../../components/PageTitle";
import { useLang, useT } from "../../i18n";

/** 管理者の登録・一覧・削除（#502）。プライマリー管理者だけが使える */
export function AdminAdmins() {
  const t = useT();
  const lang = useLang();
  const [admins, setAdmins] = useState<AdminDto[]>();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<AdminsResponse>("GET", "/admin/admins")
      .then((res) => setAdmins(res.admins))
      .catch((e) => setError(errorMessage(e)));
  }, []);

  async function run(action: () => Promise<string | undefined>) {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      setNotice(await action());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function add(e: FormEvent) {
    e.preventDefault();
    return run(async () => {
      setAdmins((await api<AdminsResponse>("POST", "/admin/admins", { email })).admins);
      setEmail("");
      return t(
        "登録しました。本人に、上の手順を伝えてください。",
        "Added. Please tell them to follow the steps above.",
      );
    });
  }

  const resend = (admin: AdminDto) =>
    run(async () => {
      await api("POST", `/admin/admins/${admin.adminId}/resend`);
      return t(
        "まだ確認が済んでいなければ、確認メールをもう一度送りました。",
        "If the address isn’t confirmed yet, the confirmation email was sent again.",
      );
    });

  async function remove(admin: AdminDto) {
    const ok = await confirmDialog(
      t(
        `${admin.email} を管理者から削除します。ログイン中なら、すぐに使えなくなります。よろしいですか？`,
        `Remove ${admin.email}? If they are logged in, they lose access right away.`,
      ),
    );
    if (!ok) return;
    await run(async () => {
      setAdmins((await api<AdminsResponse>("DELETE", `/admin/admins/${admin.adminId}`)).admins);
      return undefined;
    });
  }

  const date = (iso: string | undefined) =>
    iso ? new Date(iso).toLocaleString(lang === "en" ? "en-US" : "ja-JP") : "-";

  return (
    <section>
      <PageTitle en="Admin" ja="管理者" />
      <form className="inline-form" onSubmit={add}>
        <label>
          {t("メールアドレス", "Email address")}
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" required />
        </label>
        <button type="submit" className="primary" disabled={busy}>
          {t("登録", "Add")}
        </button>
      </form>
      <p className="muted small">
        {t(
          "登録した人に「Amazon Web Services」から英語の確認メールが届いたら、24 時間以内にリンクを開いてもらいます。その後、ログイン画面の「メールのパスコードでログイン」から一度ログインすると「有効」になります。",
          "If they receive a confirmation email from Amazon Web Services, they must open its link within 24 hours. They become active after logging in once with “Log in with an email passcode”.",
        )}
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t("メールアドレス", "Email address")}</th>
              <th>{t("役割", "Role")}</th>
              <th>{t("状態", "Status")}</th>
              <th>{t("登録日時", "Added at")}</th>
              <th>{t("操作", "Actions")}</th>
            </tr>
          </thead>
          <tbody>
            {admins?.map((a) => (
              <tr key={a.adminId}>
                <td>{a.email}</td>
                <td>{a.role === "primary" ? t("プライマリー管理者", "Primary admin") : t("管理者", "Admin")}</td>
                <td>{a.status === "active" ? t("有効", "Active") : t("確認待ち", "Pending")}</td>
                <td>{date(a.createdAt)}</td>
                <td>
                  {a.status === "pending" && (
                    <button type="button" disabled={busy} onClick={() => resend(a)}>
                      {t("確認メールを再送", "Resend confirmation")}
                    </button>
                  )}{" "}
                  {a.role !== "primary" && (
                    <button type="button" className="danger" disabled={busy} onClick={() => remove(a)}>
                      {t("削除", "Remove")}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
