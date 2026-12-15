import {
  type AdminPrizeDto,
  type AdminPrizeResponse,
  type AdminPrizesResponse,
  formatPositions,
  PRIZE_ADMIN_NOTE_MAX_LENGTH,
  PRIZE_DESCRIPTION_MAX_LENGTH,
  PRIZE_NAME_MAX_LENGTH,
  PRIZE_QUANTITY_MAX,
  parsePositions,
  prizesByPosition,
} from "@partally/shared";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../../api";
import { confirmDialog } from "../../components/ConfirmDialog";
import { Modal } from "../../components/Modal";
import { NumberField } from "../../components/NumberField";
import { PageTitle } from "../../components/PageTitle";
import { PrizeImage } from "../../components/PrizeChips";
import { useFreshList } from "../../hooks/useFreshList";
import { useOnReload } from "../../hooks/useReload";
import { tr, useLang, useT } from "../../i18n";
import { type ImageDraft, ImageField } from "./ImageField";
import { ImageUploads, uploadPrizeImage } from "./prizeImage";

/**
 * 景品の登録と、順位（上から何番目の人か）への割り当て。1 つの景品は数量の分だけ順位に割り当てられ、
 * 1 つの順位には複数の景品を割り当てられる
 */
export function AdminPrizes() {
  const t = useT();
  const [prizes, setPrizes] = useState<AdminPrizeDto[]>();
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<AdminPrizeDto | "new">();
  const [busy, setBusy] = useState(false);
  /** 割り当てが残っている景品だけを出すか。景品が減ったと勘違いしないよう、覚えずに毎回全部から始める（#411） */
  const [onlyLeft, setOnlyLeft] = useState(false);
  // 保存・削除の直後に取り直した一覧が古くても、保存したものを出し、削除したものを出さない
  const { saved, removed, merge, apply } = useFreshList(prizeIdOf);

  const load = useCallback(async () => {
    try {
      setPrizes(merge((await api<AdminPrizesResponse>("GET", "/admin/prizes")).prizes));
      setError(undefined);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [merge]);

  useEffect(() => {
    void load();
  }, [load]);
  useOnReload(load);

  async function remove(prize: AdminPrizeDto) {
    if (!(await confirmDialog(tr(`「${prize.name}」を削除します。よろしいですか？`, `Delete “${prize.name}”?`))))
      return;
    setBusy(true);
    try {
      await api("DELETE", `/admin/prizes/${prize.prizeId}`);
      removed(prize.prizeId);
      setPrizes(apply);
      await load();
    } catch (e) {
      alert(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const byPosition = prizesByPosition(prizes ?? []);
  // 全景品の合計（割り当ての漏れに気づけるように。#378）
  const totalQuantity = (prizes ?? []).reduce((sum, p) => sum + p.quantity, 0);
  const totalAssigned = (prizes ?? []).reduce((sum, p) => sum + p.positions.length, 0);
  const totalLeft = totalQuantity - totalAssigned;
  const withLeft = (prizes ?? []).filter(hasLeft);
  const listed = onlyLeft ? withLeft : (prizes ?? []);

  return (
    <section className="admin-prizes">
      <PageTitle en="Prize" ja="景品">
        <div className="title-actions">
          {/* 全景品の合計。タイトルの行はスクロールしても残るので、一覧の下の方で割り当てていても見える（#389） */}
          {prizes && prizes.length > 0 && (
            <span className="prize-totals" role="status">
              {t(
                `景品 ${prizes.length} 種類・数量 ${totalQuantity} 個のうち ${totalAssigned} 個を割り当て済み`,
                `${prizes.length} ${prizes.length === 1 ? "prize" : "prizes"} · ${totalAssigned} of ${totalQuantity} assigned`,
              )}
              <span className={`prize-totals-rest ${totalLeft > 0 ? "prize-totals-left" : "muted"}`}>
                {totalLeft > 0 ? t(`（残り ${totalLeft}）`, ` (${totalLeft} left)`) : t("（残りなし）", " (none left)")}
              </span>
            </span>
          )}
          <button type="button" className="primary" onClick={() => setEditing("new")}>
            {t("景品を登録", "Add prize")}
          </button>
        </div>
      </PageTitle>
      <p className="muted small">
        {t(
          "景品は、ランキングの上から何番目の人に渡すかで割り当てます（同じポイントのときは設定の「同じポイントのときの順位」に従います。紐づけを解除した人は数えません）。1 つの景品は数量の分だけ割り当てられ、同じ順位に複数の景品を割り当てることもできます。",
          "Assign each prize to positions from the top of the ranking (ties follow “Ranking for equal points” in Settings; unlinked people aren’t counted). A prize can be assigned to as many positions as its quantity, and a position can get more than one prize.",
        )}
      </p>
      {error && <p className="error">{error}</p>}
      {prizes?.length === 0 && <p className="muted">{t("まだ景品がありません。", "No prizes yet.")}</p>}

      {prizes && prizes.length > 0 && (
        <>
          <div className="prize-list-head">
            <h2>{t("登録した景品", "Prizes")}</h2>
            <div className="status-filter">
              <button
                type="button"
                className={onlyLeft ? "on" : undefined}
                aria-pressed={onlyLeft}
                onClick={() => setOnlyLeft((v) => !v)}
              >
                {t(`未割り当てあり（${withLeft.length}）`, `Not fully assigned (${withLeft.length})`)}
              </button>
            </div>
          </div>
          {listed.length === 0 && <p className="muted">{t("すべて割り当て済みです。", "Everything is assigned.")}</p>}
          <div className="prize-grid">
            {listed.map((p) => (
              <article key={p.prizeId} className="card prize-card">
                <PrizeImage prize={p} />
                <div className="prize-card-body">
                  <h3>{p.name}</h3>
                  <PrizeNotes prize={p} />
                  <p className="small">
                    {t(
                      `数量 ${p.quantity}・割り当て ${p.positions.length}`,
                      `Quantity ${p.quantity} · assigned ${p.positions.length}`,
                    )}
                    {p.positions.length < p.quantity && (
                      <span className="muted">
                        {t(`（残り ${p.quantity - p.positions.length}）`, ` (${p.quantity - p.positions.length} left)`)}
                      </span>
                    )}
                  </p>
                  <p className="small">
                    {p.positions.length > 0 ? (
                      t(`順位: ${formatPositions(p.positions)}`, `Positions: ${formatPositions(p.positions)}`)
                    ) : (
                      <span className="muted">{t("順位に割り当てていません", "Not assigned to any position")}</span>
                    )}
                  </p>
                </div>
                <div className="actions">
                  <button type="button" onClick={() => setEditing(p)} disabled={busy}>
                    {t("編集", "Edit")}
                  </button>
                  <button type="button" className="danger" onClick={() => remove(p)} disabled={busy}>
                    {t("削除", "Delete")}
                  </button>
                </div>
              </article>
            ))}
          </div>

          <h2>{t("順位ごとの景品", "Prizes by position")}</h2>
          {byPosition.size === 0 ? (
            <p className="muted">{t("まだ順位に割り当てていません。", "Nothing assigned yet.")}</p>
          ) : (
            <div className="table-wrap">
              <table className="prize-table">
                <thead>
                  <tr>
                    <th className="num">{t("順位", "Position")}</th>
                    <th>{t("景品", "Prize")}</th>
                  </tr>
                </thead>
                <tbody>
                  {[...byPosition].map(([position, list]) => (
                    <tr key={position}>
                      <td className="num">{position}</td>
                      <td>
                        <ul className="prize-rows">
                          {list.map((p) => (
                            <li key={p.prizeId} className="prize-row">
                              <PrizeImage prize={p} small />
                              <div className="prize-row-body">
                                <span className="prize-row-name">{p.name}</span>
                                <PrizeNotes prize={p} />
                              </div>
                              <button
                                type="button"
                                className="prize-row-edit"
                                onClick={() => setEditing(p)}
                                disabled={busy}
                                aria-label={t(`${p.name}を編集`, `Edit ${p.name}`)}
                              >
                                {t("編集", "Edit")}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {editing && (
        <PrizeFormDialog
          prize={editing === "new" ? undefined : editing}
          onClose={() => setEditing(undefined)}
          onSaved={(prize) => {
            // 新しく登録した景品が絞り込みで隠れるときは、絞り込みを外して見えるようにする
            if (editing === "new" && !hasLeft(prize)) setOnlyLeft(false);
            setEditing(undefined);
            saved(prize);
            setPrizes(apply);
            void load();
          }}
        />
      )}
    </section>
  );
}

const prizeIdOf = (p: AdminPrizeDto) => p.prizeId;

/** 割り当てが数量に届いていない（1 つも割り当てていないか、一部だけ割り当てた）景品か */
const hasLeft = (p: AdminPrizeDto) => p.positions.length < p.quantity;

/** 景品の説明と幹事メモ（管理画面だけ）。どちらも、無ければ出さない */
function PrizeNotes({ prize }: { prize: AdminPrizeDto }) {
  const t = useT();
  return (
    <>
      {prize.description && <p className="small prize-description">{prize.description}</p>}
      {prize.adminNote && (
        <p className="small prize-admin-note">
          <span className="prize-admin-note-label">{t("幹事メモ", "Organizer note")}</span>
          {prize.adminNote}
        </p>
      )}
    </>
  );
}

function PrizeFormDialog(props: {
  prize?: AdminPrizeDto;
  onClose: () => void;
  onSaved: (prize: AdminPrizeDto) => void;
}) {
  const t = useT();
  const lang = useLang();
  const { prize } = props;
  const [name, setName] = useState(prize?.name ?? "");
  const [description, setDescription] = useState(prize?.description ?? "");
  const [adminNote, setAdminNote] = useState(prize?.adminNote ?? "");
  const [quantity, setQuantity] = useState(prize?.quantity ?? 1);
  const [positionsText, setPositionsText] = useState(prize ? formatPositions(prize.positions) : "");
  /** 編集中の画像（保存済みの画像か、新しく選んだ縮小済みの画像。空なら画像なし） */
  const [image, setImage] = useState<ImageDraft>({ imageId: prize?.imageId, url: prize?.imageUrl });
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [processing, setProcessing] = useState(false);
  /** 保存し直すときに、同じ画像をアップロードし直さない */
  const [uploads] = useState(() => new ImageUploads(uploadPrizeImage));

  // 新しく選んだ画像の表示用 URL は、閉じるときにまとめて解放する
  const created = useRef<string[]>([]);
  useEffect(
    () => () => {
      for (const url of created.current) URL.revokeObjectURL(url);
    },
    [],
  );

  const parsed = parsePositions(positionsText, lang);
  const positions = "positions" in parsed ? parsed.positions : [];
  const problem =
    "error" in parsed
      ? parsed.error
      : Number.isNaN(quantity) || quantity < 1
        ? t("数量は 1 以上にしてください。", "Quantity must be at least 1.")
        : positions.length > quantity
          ? t(
              `割り当てた順位（${positions.length} 個）が数量（${quantity}）を超えています。`,
              `More positions (${positions.length}) than the quantity (${quantity}).`,
            )
          : undefined;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (problem) return;
    setSaving(true);
    setError(undefined);
    try {
      let result: AdminPrizeDto | undefined;
      await uploads.save(async () => {
        const imageId = image.blob ? await uploads.idOf(image.blob) : image.imageId;
        const body = { name, description, adminNote, quantity, positions, imageId };
        result = prize
          ? (await api<AdminPrizeResponse>("PUT", `/admin/prizes/${prize.prizeId}`, body)).prize
          : (await api<AdminPrizeResponse>("POST", "/admin/prizes", body)).prize;
      });
      if (result) props.onSaved(result);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      className="dialog prize-dialog"
      label={prize ? t("景品の編集", "Edit prize") : t("景品を登録", "Add prize")}
      onClose={props.onClose}
      closable={!saving}
    >
      <form className="card" onSubmit={onSubmit}>
        <h2>{prize ? t("景品の編集", "Edit prize") : t("景品を登録", "Add prize")}</h2>
        <label className="field">
          <span>{t("名前", "Name")}</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={PRIZE_NAME_MAX_LENGTH}
            required
            data-autofocus
          />
        </label>
        <label className="field">
          <span>{t("説明（任意）", "Description (optional)")}</span>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={PRIZE_DESCRIPTION_MAX_LENGTH}
            rows={3}
          />
        </label>
        <label className="field">
          <span>
            {t("幹事メモ（任意・参加者には見えません）", "Organizer note (optional, hidden from participants)")}
          </span>
          <textarea
            value={adminNote}
            onChange={(e) => setAdminNote(e.target.value)}
            maxLength={PRIZE_ADMIN_NOTE_MAX_LENGTH}
            rows={3}
          />
        </label>
        <ImageField
          label={t("画像", "Image")}
          variant="prize"
          image={image}
          onChange={(next) => {
            // 差し替え・外した、新しく選んだ画像の表示用 URL はすぐ解放する（選び直しで画像がたまらないように）
            if (image.blob && image.url) URL.revokeObjectURL(image.url);
            setImage(next);
          }}
          onPicked={(url) => created.current.push(url)}
          onProcessing={setProcessing}
          disabled={saving}
        />
        <NumberField
          label={t("数量", "Quantity")}
          value={quantity}
          min={1}
          max={PRIZE_QUANTITY_MAX}
          onChange={setQuantity}
        />
        <label className="field">
          <span>{t("渡す順位", "Positions")}</span>
          <input
            value={positionsText}
            onChange={(e) => setPositionsText(e.target.value)}
            placeholder={t("例: 1, 3, 5-10", "e.g. 1, 3, 5-10")}
            inputMode="text"
            autoComplete="off"
          />
          <span className="muted small">
            {t(
              "上から何番目の人に渡すかを、「,」区切りや「5-10」のような範囲で指定します（数量の分まで）。",
              "Positions from the top, separated by “,” or as ranges like “5-10” (up to the quantity).",
            )}
            {"positions" in parsed &&
              t(
                ` 割り当て ${positions.length} / 数量 ${Number.isNaN(quantity) ? "-" : quantity}`,
                ` Assigned ${positions.length} / quantity ${Number.isNaN(quantity) ? "-" : quantity}`,
              )}
          </span>
        </label>
        {problem && <p className="error">{problem}</p>}
        {error && <p className="error">{error}</p>}
        <div className="buttons">
          <button type="button" onClick={props.onClose} disabled={saving}>
            {t("キャンセル", "Cancel")}
          </button>
          <button type="submit" className="primary" disabled={saving || processing || problem !== undefined}>
            {saving ? t("保存中…", "Saving…") : t("保存", "Save")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
