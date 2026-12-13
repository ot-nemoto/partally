import {
  type GameDto,
  type GameStatus,
  gameConfirmProblem,
  gameFormatLabel,
  gameStartProblem,
  type NextQuestionRequest,
  ROUND_GAMES_MAX,
  ROUND_NAME_MAX_LENGTH,
  ROUND_TIME_LIMIT_MAX,
  type RoundDto,
  type RoundMode,
  type RoundResponse,
  type RoundsResponse,
  roundProgress,
} from "@partally/shared";
import { type FormEvent, useState } from "react";
import { api, errorMessage } from "../../../api";
import { confirmDialog } from "../../../components/ConfirmDialog";
import { Modal } from "../../../components/Modal";
import { NumberField } from "../../../components/NumberField";
import { RoundTimer } from "../../../components/RoundTimer";
import { formatRecentTime } from "../../../format";
import { type Lang, tr, useLang, useT } from "../../../i18n";
import { FORMAT_ICON } from "./formats";

const STATUS_LABEL: Record<GameStatus, [ja: string, en: string]> = {
  draft: ["下書き", "Draft"],
  open: ["開催中", "Live"],
  confirmed: ["終了", "Ended"],
};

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

/** 1 問ずつ出すラウンドの進み具合（カードの見出しの横に出す） */
function roundProgressText(
  status: GameStatus,
  progress: ReturnType<typeof roundProgress<GameDto>>,
  games: GameDto[],
  lang: Lang,
): string {
  const { total, done, current } = progress;
  const ja = lang === "ja";
  if (status !== "open") return ja ? `${total} 問・1 問ずつ` : `${total} questions · one at a time`;
  if (current) {
    const n = games.indexOf(current) + 1;
    return ja ? `${total} 問中 ${n} 問目を出しています` : `Showing ${n} of ${total}`;
  }
  return ja ? `${total} 問中 ${done} 問を終了` : `${done} of ${total} ended`;
}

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
  const [busy, setBusy] = useState(false);
  const byId = new Map(games.map((g) => [g.gameId, g]));
  const gamesOf = (r: RoundDto) => r.gameIds.flatMap((id) => byId.get(id) ?? []);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
    } catch (e) {
      alert(errorMessage(e));
    } finally {
      await props.onChanged();
      setBusy(false);
    }
  }
  const post = (r: RoundDto, action: string, body?: unknown) =>
    run(async () =>
      props.onSaved((await api<RoundResponse>("POST", `/admin/rounds/${r.roundId}/${action}`, body)).round),
    );

  const start = async (r: RoundDto) => {
    if (
      !(await confirmDialog(
        r.mode === "sequential"
          ? tr(
              `「${r.name}」を開始し、1 問目を参加者に出します。よろしいですか？`,
              `Start “${r.name}” and show the first question to participants?`,
            )
          : tr(
              `「${r.name}」を開始し、${r.gameIds.length} 問を参加者に出します。よろしいですか？`,
              `Start “${r.name}” and show ${r.gameIds.length} questions to participants?`,
            ),
      ))
    )
      return;
    return post(r, "open");
  };
  const end = async (r: RoundDto) => {
    if (
      !(await confirmDialog(
        tr(
          `「${r.name}」の ${r.gameIds.length} 問をまとめて終了し、ポイントを入れます。よろしいですか？`,
          `End all ${r.gameIds.length} questions in “${r.name}” and award points?`,
        ),
      ))
    )
      return;
    return post(r, "confirm");
  };
  /** 1 問ずつ出すラウンドで、出している問題を終了する（最後の問題ならラウンドも終了する） */
  const endLast = async (r: RoundDto, g: GameDto) => {
    if (
      !(await confirmDialog(
        tr(
          `最後の問題「${g.name}」を終了してポイントを入れ、ラウンド「${r.name}」を終了します。よろしいですか？`,
          `End the last question “${g.name}”, award points, and end the round “${r.name}”?`,
        ),
      ))
    )
      return;
    return post(r, "confirm");
  };
  /** 次の問題へ。出している問題があれば、その終了と次の問題の開始を 1 回で行う */
  const nextQuestion = async (r: RoundDto, current: GameDto | undefined, next: GameDto) => {
    if (
      !(await confirmDialog(
        current
          ? tr(
              `「${current.name}」を終了してポイントを入れ、次の問題「${next.name}」を参加者に出します。よろしいですか？`,
              `End “${current.name}”, award points, and show the next question “${next.name}” to participants?`,
            )
          : tr(
              `次の問題「${next.name}」を参加者に出します。よろしいですか？`,
              `Show the next question “${next.name}” to participants?`,
            ),
      ))
    )
      return;
    // 終えるつもりの問題を送り、ほかの端末で先に進められていたら断ってもらう
    return post(r, "next", { currentGameId: current?.gameId ?? null } satisfies NextQuestionRequest);
  };
  /** 1 問ずつ出すラウンドで、出している問題だけを下書きに戻す */
  const pauseQuestion = async (r: RoundDto, g: GameDto) => {
    if (
      !(await confirmDialog(
        tr(
          `「${g.name}」を中断して下書きに戻します。答えは残り、「次の問題へ」でもう一度出せます。よろしいですか？`,
          `Pause “${g.name}” and return it to draft? Answers are kept, and “Next question” shows it again.`,
        ),
      ))
    )
      return;
    return post(r, "stop");
  };
  /** 1 問ずつ出すラウンドで、問題と問題の間にラウンドごと下書きに戻す（終了した問題のポイントも消える） */
  const pauseRound = async (r: RoundDto, done: number) => {
    if (
      !(await confirmDialog(
        tr(
          `「${r.name}」を中断して、全問を下書きに戻します。${done > 0 ? `終了した ${done} 問で入ったポイントも消えます。` : ""}よろしいですか？`,
          `Pause “${r.name}” and return all questions to draft?${done > 0 ? ` The points from the ${done} ended ${done === 1 ? "question" : "questions"} are removed.` : ""}`,
        ),
      ))
    )
      return;
    return post(r, "stop");
  };
  const pause = async (r: RoundDto) => {
    if (
      !(await confirmDialog(
        tr(
          `「${r.name}」を中断して、全問を下書きに戻します。答えは残ります。よろしいですか？`,
          `Pause “${r.name}” and return all questions to draft? Answers are kept.`,
        ),
      ))
    )
      return;
    return post(r, "stop");
  };
  const undo = async (r: RoundDto) => {
    if (
      !(await confirmDialog(
        tr(
          `「${r.name}」の終了を取り消して、全問を下書きに戻します。入ったポイントも消えます。よろしいですか？`,
          `Undo ending “${r.name}” and return all questions to draft? The awarded points are removed.`,
        ),
      ))
    )
      return;
    return post(r, "unconfirm");
  };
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
        const inRound = gamesOf(r);
        const sequential = r.mode === "sequential";
        // 1 問ずつ出すときの位置（出している問題・次に出す問題・終了した数）
        const progress = roundProgress(inRound);
        const between = sequential && r.status === "open" && !progress.current;
        // 開始・終了できないゲームと理由（下書きは開始、開始中は終了）。ボタンを押せなくし、カードに並べて出す。
        // 1 問ずつ出すときは、次の操作で終了する問題（今の問題）と開始する問題（次の問題）だけを見る
        type Check = (game: GameDto, lang: Lang) => string | undefined;
        const checks: [GameDto, Check][] = !sequential
          ? r.status === "draft"
            ? inRound.map((g) => [g, gameStartProblem])
            : r.status === "open"
              ? inRound.map((g) => [g, gameConfirmProblem])
              : []
          : r.status === "draft"
            ? inRound.slice(0, 1).map((g) => [g, gameStartProblem])
            : r.status === "open"
              ? [
                  ...(progress.current ? [[progress.current, gameConfirmProblem] as [GameDto, Check]] : []),
                  ...(progress.next ? [[progress.next, gameStartProblem] as [GameDto, Check]] : []),
                ]
              : [];
        const problems = checks.flatMap(([g, check]) => {
          const p = check(g, lang);
          return p ? [{ gameId: g.gameId, text: t(`「${g.name}」: ${p}`, `“${g.name}”: ${p}`) }] : [];
        });
        // 右上のボタン。1 問ずつ出すときは、次の問題があれば「次の問題へ」、最後の問題を出していれば「終了」
        const showNext = sequential && r.status === "open" && progress.next !== undefined;
        const showEnd = r.status === "open" && (!sequential || (progress.current !== undefined && !progress.next));
        const problemId = `round-problem-${r.roundId}`;
        return (
          <article key={r.roundId} className={`card round-card game-${r.status}`}>
            <header className="quiz-card-header">
              <span className={`status status-${r.status}`}>{t(...STATUS_LABEL[r.status])}</span>
              <span className="muted small">
                {sequential
                  ? roundProgressText(r.status, progress, inRound, lang)
                  : t(`${r.gameIds.length} 問`, `${r.gameIds.length} questions`)}
              </span>
              {r.confirmedAt && (
                <span className="muted small">
                  {t(`${formatRecentTime(r.confirmedAt)} に終了`, `Ended at ${formatRecentTime(r.confirmedAt)}`)}
                </span>
              )}
              {r.timeLimitMinutes !== undefined && r.status !== "open" && (
                <span className="muted small round-time-limit">
                  {t(`制限時間 ${r.timeLimitMinutes} 分`, `${r.timeLimitMinutes} min limit`)}
                </span>
              )}
              {r.status === "draft" && (
                <button
                  type="button"
                  className="primary game-start"
                  onClick={() => start(r)}
                  disabled={busy || props.hasOpen || r.gameIds.length === 0 || problems.length > 0}
                  title={r.gameIds.length === 0 ? t("ゲームを入れてください", "Add games first") : undefined}
                  aria-describedby={problems.length > 0 ? problemId : undefined}
                >
                  {t("開始", "Start")}
                </button>
              )}
              {showEnd && (
                <button
                  type="button"
                  className="primary game-start"
                  onClick={() => (sequential && progress.current ? endLast(r, progress.current) : end(r))}
                  disabled={busy || problems.length > 0}
                  aria-describedby={problems.length > 0 ? problemId : undefined}
                >
                  {t("終了", "End")}
                </button>
              )}
              {showNext && (
                <button
                  type="button"
                  className="primary game-start"
                  onClick={() => progress.next && nextQuestion(r, progress.current, progress.next)}
                  disabled={busy || problems.length > 0}
                  aria-describedby={problems.length > 0 ? problemId : undefined}
                >
                  {t("次の問題へ", "Next question")}
                </button>
              )}
            </header>
            {/* 時間になったら読み直す（一覧を読むとサーバが終了する） */}
            {r.status === "open" && r.endsAt && (
              <RoundTimer endsAt={r.endsAt} onTimeUp={() => void props.onChanged()} className="small" />
            )}
            {problems.length > 0 && (
              <div id={problemId} className="game-problem small">
                <p>
                  <span aria-hidden="true">⚠ </span>
                  {showNext && progress.current
                    ? t(
                        "次へ進めないゲームがあります（各ゲームの「編集」から直せます）",
                        "Some games block moving on (fix them with Edit on each game)",
                      )
                    : r.status === "draft" || between
                      ? t(
                          "開始できないゲームがあります（各ゲームの「編集」から直せます）",
                          "Some games can’t start yet (fix them with Edit on each game)",
                        )
                      : t(
                          "終了できないゲームがあります（各ゲームの「編集」から直せます）",
                          "Some games can’t end yet (fix them with Edit on each game)",
                        )}
                </p>
                <ul>
                  {problems.map((p) => (
                    <li key={p.gameId}>{p.text}</li>
                  ))}
                </ul>
              </div>
            )}
            <h3 className="game-name">{r.name}</h3>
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
                        {/* 1 問ずつ出すときは、どの問題を出している・終了したかを並びに出す */}
                        {sequential && r.status === "open" && g.status !== "draft" && (
                          <span className={`status status-${g.status} small`}>
                            {g.status === "open" ? t("出題中", "Live") : t("終了", "Ended")}
                          </span>
                        )}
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
                <button
                  type="button"
                  className="game-actions-left"
                  onClick={() =>
                    !sequential
                      ? pause(r)
                      : progress.current
                        ? pauseQuestion(r, progress.current)
                        : pauseRound(r, progress.done)
                  }
                  disabled={busy}
                >
                  {between ? t("ラウンドを中断", "Pause round") : t("中断", "Pause")}
                </button>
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
                <button type="button" onClick={() => undo(r)} disabled={busy}>
                  {t("終了を取り消す", "Undo end")}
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
  // 制限時間（分）。空欄（NaN）は無し
  const [timeLimit, setTimeLimit] = useState(props.round?.timeLimitMinutes ?? Number.NaN);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const editable = (props.round?.status ?? "draft") === "draft";
  const byId = new Map(props.games.map((g) => [g.gameId, g]));
  const inOthers = new Set(props.rounds.filter((r) => r.roundId !== props.round?.roundId).flatMap((r) => r.gameIds));
  // 入れられるのは、下書きで、ほかのラウンドに入っていないゲーム（作った順）
  const addable = props.games.filter(
    (g) => g.status === "draft" && !inOthers.has(g.gameId) && !gameIds.includes(g.gameId),
  );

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
      const body = { name, gameIds, mode, timeLimitMinutes: Number.isNaN(timeLimit) ? null : timeLimit };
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
        <NumberField
          label={t("制限時間（分）", "Time limit (minutes)")}
          value={timeLimit}
          min={1}
          max={ROUND_TIME_LIMIT_MAX}
          onChange={setTimeLimit}
          optional
        />
        <p className="muted small round-time-limit-note">
          {t(
            "開始からこの時間がたつと、自動で終了してポイントが入ります（1 問ずつ出すときは、出している問題で終わり、残りの問題は出しません）。空欄なら自動では終了しません。開始中にも直せます。",
            "When this much time has passed since the start, the round ends automatically and points are awarded (one at a time: it ends on the current question, and the rest aren’t shown). Leave it empty to never end automatically. You can change it while the round is live.",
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
                      disabled={gameIds.length >= ROUND_GAMES_MAX}
                    >
                      {t("追加", "Add")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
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
