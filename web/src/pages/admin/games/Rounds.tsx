import {
  allowsChallengeInRound,
  type GameDto,
  type GameStatus,
  gameFormatLabel,
  ROUND_GAMES_MAX,
  ROUND_NAME_MAX_LENGTH,
  ROUND_REVEAL_MAX_SECONDS,
  ROUND_TIME_LIMIT_MAX_SECONDS,
  ROUND_TIME_LIMIT_MIN_SECONDS,
  type RoundDto,
  type RoundMode,
  type RoundResponse,
  type RoundsResponse,
} from "@partally/shared";
import { type FormEvent, useState } from "react";
import { api, errorMessage } from "../../../api";
import { confirmDialog } from "../../../components/ConfirmDialog";
import { Modal } from "../../../components/Modal";
import { NumberField } from "../../../components/NumberField";
import { tr, useLang, useT } from "../../../i18n";
import { FORMAT_ICON } from "./formats";
import {
  RoundChallenge,
  RoundControls,
  RoundGameMark,
  RoundStopButtons,
  roundView,
  useRoundActions,
} from "./roundActions";

/**
 * 制限時間の「秒」の欄に入れられる数。90 と入れたら 1 分 30 秒とみなす。範囲は分と合わせて確かめ、外れたら理由を出す。
 * この数を超えると黙って小さくなるので、上限（180 分）より十分大きくして、必ず理由が出るようにする（#448）
 */
const LIMIT_SECONDS_INPUT_MAX = 99_999;

/** ラウンドの出し方の選択肢 */
const ROUND_MODE_OPTIONS: { value: RoundMode; label: [string, string]; description: [string, string] }[] = [
  {
    value: "all",
    label: ["まとめて出す", "All at once"],
    description: [
      "「開始」で全問を一度に出し、「終了」で全問をまとめて終了します。",
      "“Start” shows every question at once, and “End” ends them all together.",
    ],
  },
  {
    value: "sequential",
    label: ["1 問ずつ出す", "One at a time"],
    description: [
      "「開始」で 1 問目を出し、「次の問題へ」で今の問題を終了して次の問題を出します。最後の問題の「終了」でラウンドも終わります。",
      "“Start” shows the first question, and “Next question” ends the current one and shows the next. “End” on the last question ends the round.",
    ],
  },
];

/**
 * ラウンド（複数のゲームをまとめて開始・終了する単位）の一覧。準備でゲームを入れておき、当日は右上の開始・終了だけで進める。
 * 中のゲームは出す順に並べ、それぞれの編集・プレビューをここから開ける。操作の後は onChanged でゲームとラウンドを読み直す
 */
export function RoundsSection(props: {
  rounds: RoundDto[];
  games: GameDto[];
  /** 出すラウンドの状態（状態の絞り込み） */
  shown: Set<GameStatus>;
  /** 「ラウンドを作る」を押した（作るダイアログを開く） */
  creating: boolean;
  onCreateClose: () => void;
  onEditGame: (game: GameDto) => void;
  onPreviewGame: (game: GameDto) => void;
  /** ゲームかラウンドが開催中（開始できない） */
  hasOpen: boolean;
  onChanged: () => Promise<void>;
  /** 保存・状態を変えたラウンドを、一覧の取り直しを待たずに画面へ入れる */
  onSaved: (round: RoundDto) => void;
  /** 削除したラウンドを、一覧の取り直しを待たずに画面から外す */
  onRemoved: (roundId: string) => void;
}) {
  const { rounds, games } = props;
  const visible = rounds.filter((r) => props.shown.has(r.status));
  const t = useT();
  const lang = useLang();
  const [editing, setEditing] = useState<RoundDto>();
  const actions = useRoundActions({ onSaved: props.onSaved, onChanged: props.onChanged });
  const { busy, run, toDraft } = actions;
  const remove = async (r: RoundDto) => {
    if (
      !(await confirmDialog(
        tr(
          `ラウンド「${r.name}」を削除します（中のゲームは残ります）。よろしいですか？`,
          `Delete the round “${r.name}”? (Its games are kept.)`,
        ),
      ))
    )
      return;
    return run(async () => {
      await api("DELETE", `/admin/rounds/${r.roundId}`);
      props.onRemoved(r.roundId);
    });
  };
  /** 出しているラウンドの中で 1 つ上（下）と入れ替える。隠しているラウンドを飛ばして、見えている隣の位置へ動かす */
  const move = (index: number, delta: number) => {
    const ids = rounds.map((r) => r.roundId);
    const from = ids.indexOf(visible[index]!.roundId);
    const to = ids.indexOf(visible[index + delta]!.roundId);
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved!);
    return run(() => api<RoundsResponse>("PUT", "/admin/rounds/order", { roundIds: ids }));
  };
  const hiddenCount = rounds.length - visible.length;
  const dialogRound = editing ?? (props.creating ? "new" : undefined);
  const closeDialog = () => {
    setEditing(undefined);
    props.onCreateClose();
  };

  return (
    <section className="rounds">
      <p className="muted small">
        {t(
          "複数のゲームをまとめて出すときに使います。準備でゲームを入れておき、当日は右上の「開始」で全問を出し、「終了」で全問をまとめて終了します。ラウンドに入れたゲームは、1 問だけでは開始・終了できません。",
          "Use rounds to show several games at once. Add games while preparing; on the day, “Start” shows all questions and “End” ends them all together. Games in a round can’t be started or ended on their own.",
        )}
      </p>
      {rounds.length === 0 && <p className="muted">{t("まだラウンドがありません。", "No rounds yet.")}</p>}
      {hiddenCount > 0 && (
        <p className="muted small">{t(`${hiddenCount} 件を非表示にしています。`, `${hiddenCount} hidden.`)}</p>
      )}
      {rounds.length > 0 && visible.length === 0 && (
        <p className="muted">
          {props.shown.size === 0
            ? t("表示する状態を選んでください。", "Choose which statuses to show.")
            : t("選んだ状態のラウンドはありません。", "No rounds with the chosen statuses.")}
        </p>
      )}
      {visible.map((r, i) => {
        const view = roundView(r, games, lang);
        const { games: inRound } = view;
        return (
          <article key={r.roundId} className={`card round-card game-${r.status}`}>
            <RoundControls round={r} view={view} actions={actions} hasOpen={props.hasOpen} onTimeUp={props.onChanged} />
            <h3 className="game-name">{r.name}</h3>
            <RoundChallenge round={r} view={view} actions={actions} />
            {inRound.length === 0 ? (
              <p className="muted small">
                {t("まだゲームが入っていません。「編集」で入れてください。", "No games yet. Add them in “Edit”.")}
              </p>
            ) : (
              <ol className="round-card-games">
                {inRound.map((g) => (
                  <li key={g.gameId}>
                    <div className="round-game-row">
                      <span className="round-game-name">
                        <span aria-hidden="true">{FORMAT_ICON[g.format]} </span>
                        {g.name}
                        <span className="muted small">
                          {t(`（${gameFormatLabel(g.format, lang)}）`, ` (${gameFormatLabel(g.format, lang)})`)}
                        </span>
                        {/* 1 問ずつ出すときと途中で終えたときは、どの問題を出している・判定した（代表チャレンジ）・終了したかを並びに出す */}
                        <RoundGameMark mark={view.markOf(g)} />
                      </span>
                      <span className="round-game-actions">
                        <button
                          type="button"
                          className="small"
                          onClick={() => props.onPreviewGame(g)}
                          aria-label={t(`「${g.name}」のプレビュー`, `Preview “${g.name}”`)}
                        >
                          {t("プレビュー", "Preview")}
                        </button>
                        <button
                          type="button"
                          className="small"
                          onClick={() => props.onEditGame(g)}
                          disabled={busy}
                          aria-label={t(`「${g.name}」を編集`, `Edit “${g.name}”`)}
                        >
                          {t("編集", "Edit")}
                        </button>
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            )}
            <div className="actions game-actions">
              {r.status === "open" ? (
                <RoundStopButtons round={r} view={view} actions={actions} />
              ) : (
                <button type="button" className="danger game-actions-left" onClick={() => remove(r)} disabled={busy}>
                  {t("削除", "Delete")}
                </button>
              )}
              <button
                type="button"
                onClick={() => move(i, -1)}
                disabled={busy || i === 0}
                aria-label={t("上へ", "Move up")}
              >
                ↑
              </button>
              <button
                type="button"
                onClick={() => move(i, 1)}
                disabled={busy || i === visible.length - 1}
                aria-label={t("下へ", "Move down")}
              >
                ↓
              </button>
              {r.status === "confirmed" && (
                <button type="button" onClick={() => toDraft(r, view)} disabled={busy}>
                  {t("下書きに戻す", "Back to draft")}
                </button>
              )}
              <button type="button" onClick={() => setEditing(r)} disabled={busy}>
                {t("編集", "Edit")}
              </button>
            </div>
          </article>
        );
      })}
      {dialogRound && (
        <RoundDialog
          round={dialogRound === "new" ? undefined : dialogRound}
          rounds={rounds}
          games={games}
          onClose={closeDialog}
          onSaved={async (round) => {
            closeDialog();
            props.onSaved(round);
            await props.onChanged();
          }}
        />
      )}
    </section>
  );
}

/** ラウンドの作成・編集。名前と、入れるゲーム（出す順）を決める。開始中・終了済みは名前だけ直せる */
function RoundDialog(props: {
  round?: RoundDto;
  rounds: RoundDto[];
  games: GameDto[];
  onClose: () => void;
  onSaved: (round: RoundDto) => Promise<void>;
}) {
  const t = useT();
  const lang = useLang();
  const [name, setName] = useState(props.round?.name ?? "");
  const [gameIds, setGameIds] = useState<string[]>(props.round?.gameIds ?? []);
  const [mode, setMode] = useState<RoundMode>(props.round?.mode ?? "all");
  // 制限時間（分と秒。#444）。両方が空欄（NaN）なら無し。0 の側は空欄で出す（「5 分」なら、分を消すだけで無しにできるように）
  const savedLimit = props.round?.timeLimitSeconds;
  const [limitMinutes, setLimitMinutes] = useState(Math.floor((savedLimit ?? 0) / 60) || Number.NaN);
  const [limitSeconds, setLimitSeconds] = useState((savedLimit ?? 0) % 60 || Number.NaN);
  const timeLimit =
    Number.isNaN(limitMinutes) && Number.isNaN(limitSeconds)
      ? undefined
      : (limitMinutes || 0) * 60 + (limitSeconds || 0);
  const limitOutOfRange =
    timeLimit !== undefined && (timeLimit < ROUND_TIME_LIMIT_MIN_SECONDS || timeLimit > ROUND_TIME_LIMIT_MAX_SECONDS);
  // 答えを出す時間（秒。#482）。1 問ずつ出すラウンドで、制限時間があるときだけ使う。空欄（NaN）なら無し
  const [revealSeconds, setRevealSeconds] = useState(props.round?.revealSeconds ?? Number.NaN);
  const revealUsable = mode === "sequential" && timeLimit !== undefined;
  // 入力欄が 0〜上限の整数にそろえる
  const reveal = revealUsable && !Number.isNaN(revealSeconds) ? revealSeconds : undefined;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const editable = (props.round?.status ?? "draft") === "draft";
  const byId = new Map(props.games.map((g) => [g.gameId, g]));
  const inOthers = new Set(props.rounds.filter((r) => r.roundId !== props.round?.roundId).flatMap((r) => r.gameIds));
  // 入れられるのは、下書きで、ほかのラウンドに入っていないゲーム（作った順）
  const addable = props.games.filter(
    (g) => g.status === "draft" && !inOthers.has(g.gameId) && !gameIds.includes(g.gameId),
  );

  const challengeAllowed = allowsChallengeInRound({ mode, timeLimitSeconds: timeLimit });
  const challengeRule = t(
    "代表チャレンジは、承認と判定を待つので、「1 問ずつ出す」で制限時間の無いラウンドにだけ入れられます。",
    "Challenge games wait for you to approve and judge, so they can only be in a one-at-a-time round without a time limit.",
  );
  /** 入れた後で、入れられない出し方・制限時間に変えた */
  const challengeConflict = !challengeAllowed && gameIds.some((id) => byId.get(id)?.format === "challenge");

  const move = (index: number, delta: number) =>
    setGameIds((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(index + delta, 0, moved!);
      return next;
    });

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(undefined);
    try {
      const body = { name, gameIds, mode, timeLimitSeconds: timeLimit ?? null, revealSeconds: reveal || null };
      const res = props.round
        ? await api<RoundResponse>("PUT", `/admin/rounds/${props.round.roundId}`, body)
        : await api<RoundResponse>("POST", "/admin/rounds", body);
      await props.onSaved(res.round);
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  }

  const title = props.round ? t("ラウンドの編集", "Edit round") : t("ラウンドを作る", "New round");
  return (
    <Modal className="dialog round-dialog" label={title} onClose={props.onClose} closable={!saving}>
      <form className="card" onSubmit={onSubmit}>
        <h2>{title}</h2>
        <label className="field">
          <span>{t("名前", "Name")}</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={ROUND_NAME_MAX_LENGTH}
            placeholder={t("例: 第 1 部 クイズ", "e.g. Part 1 quiz")}
            required
          />
        </label>
        <fieldset className="round-mode" disabled={!editable}>
          <legend className="small">{t("出し方", "How to show")}</legend>
          {ROUND_MODE_OPTIONS.map((o) => (
            <label key={o.value}>
              <input
                type="radio"
                name="round-mode"
                value={o.value}
                checked={mode === o.value}
                onChange={() => setMode(o.value)}
              />
              <span className="round-mode-text">
                <strong>{t(...o.label)}</strong>
                <span className="muted small">{t(...o.description)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="round-time-limit-fields">
          <NumberField
            label={
              mode === "sequential"
                ? t("1 問ごとの制限時間（分）", "Time limit per question (minutes)")
                : t("制限時間（分）", "Time limit (minutes)")
            }
            value={limitMinutes}
            max={ROUND_TIME_LIMIT_MAX_SECONDS / 60}
            onChange={setLimitMinutes}
            optional
          />
          <NumberField
            label={t("（秒）", "(seconds)")}
            value={limitSeconds}
            max={LIMIT_SECONDS_INPUT_MAX}
            onChange={setLimitSeconds}
            optional
          />
        </div>
        {limitOutOfRange && (
          <p className="error">
            {t(
              `制限時間は ${ROUND_TIME_LIMIT_MIN_SECONDS} 秒〜${ROUND_TIME_LIMIT_MAX_SECONDS / 60} 分にしてください（無しにするなら、分も秒も空欄にします）。`,
              `Use ${ROUND_TIME_LIMIT_MIN_SECONDS} seconds to ${ROUND_TIME_LIMIT_MAX_SECONDS / 60} minutes, or leave both empty for no limit.`,
            )}
          </p>
        )}
        {revealUsable && (
          <>
            <NumberField
              label={t("答えを出す時間（秒）", "Time to show the answer (seconds)")}
              value={revealSeconds}
              max={ROUND_REVEAL_MAX_SECONDS}
              onChange={setRevealSeconds}
              optional
            />
            <p className="muted small">
              {t(
                "時間になったら、その問題を終了して、この秒数だけ参加者に答え（各ゲームの「答え」）を出してから次の問題に切り替えます。最後の問題では待たずにラウンドを終えます（答えはそのまま出ます）。空欄なら、すぐ次の問題に切り替わります。",
                "When time is up, the question ends and its answer (each game’s Answer) is shown to participants for this many seconds before the next question. The last question ends the round right away (its answer stays shown). Leave it empty to switch to the next question right away.",
              )}
            </p>
          </>
        )}
        <p className="muted small round-time-limit-note">
          {mode === "sequential"
            ? t(
                "問題を出してからこの時間がたつと、自動でその問題を終了してポイントを入れ、次の問題に切り替わります（最後の問題なら、ラウンドも終わります）。時間は問題ごとに数え直します。空欄なら自動では切り替わりません。開始中にも直せます。",
                "When this much time has passed since a question was shown, it ends automatically, points are awarded, and the next question is shown (the last question also ends the round). The time restarts for each question. Leave it empty to never switch automatically. You can change it while the round is live.",
              )
            : t(
                "開始からこの時間がたつと、自動で終了してポイントが入ります。空欄なら自動では終了しません。開始中にも直せます。",
                "When this much time has passed since the start, the round ends automatically and points are awarded. Leave it empty to never end automatically. You can change it while the round is live.",
              )}
        </p>
        <h3 className="small">
          {t(`入れるゲーム（出す順。${ROUND_GAMES_MAX} 問まで）`, `Games (in order, up to ${ROUND_GAMES_MAX})`)}
        </h3>
        {!editable && (
          <p className="muted small">
            {t(
              "開始中・終了済みのラウンドは、ゲームの出し入れと出し方の変更ができません（名前は直せます）。",
              "Games and how they’re shown can’t be changed while the round is live or ended (the name can be changed).",
            )}
          </p>
        )}
        {gameIds.length === 0 ? (
          <p className="muted small">
            {t("まだ入っていません。下から追加してください。", "None yet. Add from below.")}
          </p>
        ) : (
          <ol className="round-dialog-list">
            {gameIds.map((id, i) => {
              const g = byId.get(id);
              return (
                <li key={id}>
                  <span className="round-dialog-name">
                    {g ? `${FORMAT_ICON[g.format]} ${g.name}` : t("（削除したゲーム）", "(deleted game)")}
                  </span>
                  {editable && (
                    <span className="round-dialog-buttons">
                      <button
                        type="button"
                        onClick={() => move(i, -1)}
                        disabled={i === 0}
                        aria-label={t("上へ", "Move up")}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        onClick={() => move(i, 1)}
                        disabled={i === gameIds.length - 1}
                        aria-label={t("下へ", "Move down")}
                      >
                        ↓
                      </button>
                      <button type="button" onClick={() => setGameIds((prev) => prev.filter((x) => x !== id))}>
                        {t("外す", "Remove")}
                      </button>
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        )}
        {editable && (
          <>
            <h3 className="small">
              {t(
                "追加できるゲーム（下書きで、ほかのラウンドに入っていないもの）",
                "Games you can add (drafts not in another round)",
              )}
            </h3>
            {!challengeAllowed && addable.some((g) => g.format === "challenge") && (
              <p className="muted small">{challengeRule}</p>
            )}
            {addable.length === 0 ? (
              <p className="muted small">{t("ありません。", "None.")}</p>
            ) : (
              <ul className="round-dialog-list">
                {addable.map((g) => (
                  <li key={g.gameId}>
                    <span className="round-dialog-name">
                      {FORMAT_ICON[g.format]} {g.name}
                      <span className="muted small">
                        {t(`（${gameFormatLabel(g.format, lang)}）`, ` (${gameFormatLabel(g.format, lang)})`)}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setGameIds((prev) => [...prev, g.gameId])}
                      disabled={gameIds.length >= ROUND_GAMES_MAX || (g.format === "challenge" && !challengeAllowed)}
                    >
                      {t("追加", "Add")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {challengeConflict && (
          <p className="error">
            {challengeRule}
            {t(
              "出し方か制限時間を戻すか、代表チャレンジを外してください。",
              " Change how it’s shown or the time limit back, or remove the Challenge games.",
            )}
          </p>
        )}
        {error && <p className="error">{error}</p>}
        <div className="buttons">
          <button type="button" onClick={props.onClose} disabled={saving}>
            {t("キャンセル", "Cancel")}
          </button>
          <button type="submit" className="primary" disabled={saving || challengeConflict || limitOutOfRange}>
            {t("保存", "Save")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
