import type { AdminMeResponse, PinStatus, UserDto, UserResponse, UsersResponse } from "@partally/shared";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../../api";
import { confirmDialog } from "../../components/ConfirmDialog";
import { Modal } from "../../components/Modal";
import { PageTitle } from "../../components/PageTitle";
import { StatusFilter, useShownStatuses } from "../../components/StatusFilter";
import { SwitchField } from "../../components/SwitchField";
import { useNames, useT } from "../../i18n";

const PIN_LABEL: Record<PinStatus, [ja: string, en: string]> = {
  none: ["未設定", "Not set"],
  set: ["設定済み", "Set"],
  locked: ["ロック中", "Locked"],
};

/** 出し入れできる列（ポイントの内訳）。初めは隠す */
const DETAIL_COLUMNS = ["upload", "public", "received", "given", "game"] as const;
type DetailColumn = (typeof DETAIL_COLUMNS)[number];

const DETAIL_LABEL: Record<DetailColumn, [ja: string, en: string]> = {
  upload: ["アップロード", "Uploads"],
  public: ["公開", "Public"],
  received: ["選ばれた", "Favorited"],
  given: ["選んだ", "Gave"],
  game: ["ゲーム点", "Game pts"],
};

const DETAIL_VALUE: Record<DetailColumn, (u: UserDto) => number | undefined> = {
  upload: (u) => u.uploadCount,
  public: (u) => u.approvedCount,
  received: (u) => u.favoritesReceived,
  given: (u) => u.favoritesGiven,
  game: (u) => u.gamePoints,
};

export function AdminUsers() {
  const t = useT();
  const tn = useNames();
  const { shown, toggle } = useShownStatuses("partally.admin.userColumns", DETAIL_COLUMNS, {
    initial: [],
    scrollToTop: false,
  });
  const columns = DETAIL_COLUMNS.filter((c) => shown.has(c));
  const labels = Object.fromEntries(DETAIL_COLUMNS.map((c) => [c, t(...DETAIL_LABEL[c])])) as Record<
    DetailColumn,
    string
  >;
  const [users, setUsers] = useState<UserDto[]>();
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<UserDto>();

  const load = useCallback(() => {
    api<UsersResponse>("GET", "/admin/users")
      .then((res) => {
        setUsers(res.users);
        setError(undefined);
      })
      .catch((e) => setError(errorMessage(e)));
  }, []);

  useEffect(load, [load]);

  // 「この人で開く」を使える環境か（develop とローカルだけ。#438）。読めなければ出さない
  const [canOpen, setCanOpen] = useState(false);
  useEffect(() => {
    api<AdminMeResponse>("GET", "/admin/me")
      .then((res) => setCanOpen(res.openAsParticipant === true))
      .catch(() => undefined);
  }, []);

  /** その参加者としてログインし、ホームを新しいタブで開く（デバッグ用。管理画面のログインはそのまま） */
  async function openAs(user: UserDto) {
    // 応答を待ってから開くとポップアップとして止められるので、先に空のタブを開いておく
    const tab = window.open("", "_blank");
    if (!tab) {
      alert(
        t(
          "新しいタブを開けませんでした。ブラウザでポップアップを許可してください。",
          "Couldn’t open a new tab. Allow pop-ups in your browser.",
        ),
      );
      return;
    }
    try {
      await api("POST", `/admin/users/${user.userId}/open`);
      tab.location.replace("/");
    } catch (e) {
      tab.close();
      alert(errorMessage(e));
    }
  }

  function replace(user: UserDto) {
    setUsers((prev) => prev?.map((u) => (u.userId === user.userId ? user : u)));
  }

  async function unbind(user: UserDto) {
    if (
      !(await confirmDialog(
        t(
          `${tn.name(user.displayName)} と QR コードの紐づけを解除します。\n本人は再ログインできなくなり、その QR は新規登録用に戻ります。よろしいですか？`,
          `Unlink ${tn.name(user.displayName)} from the QR code?\nThey won’t be able to log in again, and the QR code goes back to unused.`,
        ),
      ))
    ) {
      return;
    }
    try {
      const res = await api<UserResponse>("POST", `/admin/users/${user.userId}/unbind`);
      replace(res.user);
    } catch (e) {
      alert(errorMessage(e));
    }
  }

  /** 暗証番号のロックを解除する（間違えた回数を 0 に戻す） */
  async function unlockPin(user: UserDto) {
    if (
      !(await confirmDialog(
        t(
          `${tn.name(user.displayName)} の暗証番号のロックを解除します。よろしいですか？`,
          `Unlock the PIN of ${tn.name(user.displayName)}?`,
        ),
      ))
    )
      return;
    try {
      replace((await api<UserResponse>("POST", `/admin/users/${user.userId}/pin/unlock`)).user);
    } catch (e) {
      alert(errorMessage(e));
    }
  }

  /** 暗証番号を消す（忘れた人。次にほかの端末で QR コードを読み込んだときに決め直す） */
  async function clearPin(user: UserDto) {
    if (
      !(await confirmDialog(
        t(
          `${tn.name(user.displayName)} の暗証番号を消します。\n次にログインしていない端末で QR コードを読み込んだ人が、新しい暗証番号を決められます。本人がその場で読み込むときに消してください。よろしいですか？`,
          `Clear the PIN of ${tn.name(user.displayName)}?\nThe next person to scan the QR code on a device that isn’t logged in can set a new PIN, so do this only while they scan it in front of you.`,
        ),
      ))
    ) {
      return;
    }
    try {
      replace((await api<UserResponse>("DELETE", `/admin/users/${user.userId}/pin`)).user);
    } catch (e) {
      alert(errorMessage(e));
    }
  }

  const active = users?.filter((u) => u.status === "active").length ?? 0;

  return (
    <section>
      <PageTitle en="User" ja="ユーザ管理">
        <div className="title-actions">
          <StatusFilter statuses={DETAIL_COLUMNS} labels={labels} shown={shown} onToggle={toggle} />
        </div>
      </PageTitle>
      {error && <p className="error">{error}</p>}
      {users && (
        <p className="muted">
          {t(`登録 ${active} 名`, `${active} registered`)}
          {users.length > active &&
            t(`（解除済み ${users.length - active} 名）`, ` (${users.length - active} unlinked)`)}
        </p>
      )}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t("表示名", "Name")}</th>
              <th className="num">{t("ポイント", "Points")}</th>
              {columns.map((c) => (
                <th key={c} className="num">
                  {labels[c]}
                </th>
              ))}
              <th>{t("状態", "Status")}</th>
              <th>{t("暗証番号", "PIN")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users?.map((u) => (
              <tr key={u.userId} className={u.status === "unbound" ? "dimmed" : undefined}>
                <td>{tn.name(u.displayName)}</td>
                <td className="num">
                  <strong>{u.points}</strong>
                </td>
                {columns.map((c) => (
                  <td key={c} className="num">
                    {DETAIL_VALUE[c](u)}
                  </td>
                ))}
                <td>
                  {u.status === "active" ? t("登録済み", "Active") : t("解除済み", "Unlinked")}
                  {u.excluded && <span className="user-excluded">{t("・幹事", " · organizer")}</span>}
                </td>
                <td className={u.pin === "locked" ? "pin-locked nowrap" : "nowrap"}>
                  {u.status === "active" && u.pin ? t(...PIN_LABEL[u.pin]) : ""}
                </td>
                <td>
                  <div className="actions">
                    <button type="button" onClick={() => setEditing(u)}>
                      {t("編集", "Edit")}
                    </button>
                    {canOpen && u.status === "active" && (
                      <button type="button" onClick={() => void openAs(u)}>
                        {t("この人で開く", "Open as")}
                      </button>
                    )}
                    {u.status === "active" && u.pin === "locked" && (
                      <button type="button" onClick={() => unlockPin(u)}>
                        {t("ロック解除", "Unlock")}
                      </button>
                    )}
                    {u.status === "active" && u.pin !== undefined && u.pin !== "none" && (
                      <button type="button" onClick={() => clearPin(u)}>
                        {t("暗証番号を消す", "Clear PIN")}
                      </button>
                    )}
                    {u.status === "active" && (
                      <button type="button" className="danger" onClick={() => unbind(u)}>
                        {t("紐づけ解除", "Unlink")}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && (
        <EditUserDialog
          user={editing}
          onClose={() => setEditing(undefined)}
          onSaved={(u) => {
            replace(u);
            setEditing(undefined);
          }}
        />
      )}
    </section>
  );
}

function EditUserDialog(props: { user: UserDto; onClose: () => void; onSaved: (user: UserDto) => void }) {
  const t = useT();
  const [name, setName] = useState(props.user.name);
  const [epithet, setEpithet] = useState(props.user.epithet);
  const [excluded, setExcluded] = useState(props.user.excluded === true);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(undefined);
    try {
      const res = await api<UserResponse>("PATCH", `/admin/users/${props.user.userId}`, {
        name,
        epithet,
        excluded,
      });
      props.onSaved(res.user);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      className="dialog user-dialog"
      label={t("ユーザの編集", "Edit user")}
      onClose={props.onClose}
      closable={!saving}
    >
      <form className="card" onSubmit={onSubmit}>
        <h2>{t("ユーザの編集", "Edit user")}</h2>
        <label className="field">
          <span>{t("二つ名", "Title (二つ名)")}</span>
          <input value={epithet} onChange={(e) => setEpithet(e.target.value)} maxLength={20} required />
        </label>
        <label className="field">
          <span>{t("名前", "Name")}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={20} required />
        </label>
        <SwitchField
          label={t(
            "ランキング・景品の対象外にする（幹事など）",
            "Leave out of the ranking and prizes (organizers, etc.)",
          )}
          description={t(
            "ゲームや写真にはこれまでどおり参加でき、ポイントも数えます。参加者に見せるランキング・推移には出ず、景品の順位は次の人から繰り上げて数えます。",
            "They can still play and post, and their points are counted. They are hidden from the ranking and trend shown to participants, and prize positions skip them.",
          )}
          checked={excluded}
          onChange={setExcluded}
        />
        {error && <p className="error">{error}</p>}
        <div className="buttons">
          <button type="button" onClick={props.onClose} disabled={saving}>
            {t("キャンセル", "Cancel")}
          </button>
          <button type="submit" className="primary" disabled={saving}>
            {t("保存", "Save")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
