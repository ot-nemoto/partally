import {
  formatRankRange,
  type GameDto,
  type GameResponse,
  type GameStatus,
  type GamesResponse,
  gameConfirmProblem,
  gameFormatLabel,
  gameStartProblem,
  hasGameAnswers,
  hasGameChoices,
  hasGameRanks,
  type RoundDto,
  type RoundsResponse,
  rankUnit,
  type TokensResponse,
  type UsersResponse,
} from "@partally/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NavLink } from "react-router-dom";
import { ApiError, api, errorMessage } from "../../api";
import { confirmDialog } from "../../components/ConfirmDialog";
import { PageTitle } from "../../components/PageTitle";
import { StatusFilter, useShownStatuses } from "../../components/StatusFilter";
import { SwitchField } from "../../components/SwitchField";
import { formatRecentTime } from "../../format";
import { useFreshList } from "../../hooks/useFreshList";
import { useOnReload } from "../../hooks/useReload";
import { people, pts, tr, useLang, useT } from "../../i18n";
import { ChallengePanel } from "./games/ChallengePanel";
import { FORMAT_ICON } from "./games/formats";
import { GameAnswersDialog } from "./games/GameAnswersDialog";
import { GameFormDialog } from "./games/GameFormDialog";
import { GamePreviewDialog } from "./games/GamePreviewDialog";
import { type Member, MemberPickerDialog } from "./games/MemberPickerDialog";
import { RoundsSection } from "./games/Rounds";

const STATUS_LABEL: Record<GameStatus, [ja: string, en: string]> = {
  draft: ["下書き", "Draft"],
  open: ["開催中", "Live"],
  confirmed: ["終了", "Ended"],
};

/** 表示・非表示を切り替えるボタンの並び */
const STATUSES: GameStatus[] = ["open", "draft", "confirmed"];

/** 保存した直後の一覧の取得が古い内容を返しうる間（一覧は少し遅れて反映される） */
const FRESH_MS = 10_000;
const roundIdOf = (r: RoundDto) => r.roundId;

/** 「更新」で、もう一度取り直すまでの間 */
const RELOAD_AGAIN_MS = 2_000;

/** ゲームの表示で、ラウンドに入っているゲームも出すか（このブラウザに覚える） */
const WITH_ROUNDS_KEY = "partally.admin.gamesWithRounds";

/**
 * ゲーム。形式はクイズ・ドボン・多数決・数値予想・投票・合言葉・抽選・結果入力（アイコンと説明は games/formats.ts）。
 * 下書き →（開始）→ 開催中（参加者に知らせる。同時に 1 つだけ）→（終了）→ 終了（その時刻でポイントが入る）と進める。
 * 「ゲーム」（/admin/games）と「ラウンド」（/admin/games/rounds）の表示をタブで切り替える。ゲームの表示は、
 * 初めはラウンドに入っていないゲームだけを出す（ラウンドのゲームはラウンドの表示で、ラウンドごとに見る）
 */
export function AdminGames(props: { view?: "games" | "rounds" }) {
  const view = props.view ?? "games";
  const t = useT();
  const lang = useLang();
  const statusLabels: Record<GameStatus, string> = {
    draft: t(...STATUS_LABEL.draft),
    open: t(...STATUS_LABEL.open),
    confirmed: t(...STATUS_LABEL.confirmed),
  };
  const [games, setGames] = useState<GameDto[]>();
  const [rounds, setRounds] = useState<RoundDto[]>([]);
  // ラウンドも、保存・削除の直後に取り直した一覧が古くても、保存したものを出し、削除したものを出さない
  const roundsFresh = useFreshList(roundIdOf);
  const mergeRounds = roundsFresh.merge;
  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<GameDto | "new">();
  /** 人を選んでいる枠。ゲームは開くたびに今の一覧から引く（古い内容で上書きしないように） */
  const [picking, setPicking] = useState<{ gameId: string; slotId: string }>();
  const [answers, setAnswers] = useState<GameDto>();
  const [previewing, setPreviewing] = useState<GameDto>();
  const [busy, setBusy] = useState(false);
  const { shown, toggle, reveal } = useShownStatuses("partally.admin.gameStatuses", STATUSES);
  const [withRounds, setWithRounds] = useState(() => {
    try {
      return localStorage.getItem(WITH_ROUNDS_KEY) === "true";
    } catch {
      return false;
    }
  });
  const changeWithRounds = (value: boolean) => {
    setWithRounds(value);
    try {
      localStorage.setItem(WITH_ROUNDS_KEY, String(value));
    } catch {
      // 覚えられなくても、この画面の間は切り替わる
    }
  };
  const [creatingRound, setCreatingRound] = useState(false);
  // 2 つの表示は同じ部品なので、タブや「戻る」で表示が変わっても状態が残る。ラウンドの表示を離れたら、作るダイアログを開く指示を消す
  useEffect(() => {
    if (view !== "rounds") setCreatingRound(false);
  }, [view]);
  /** この画面で削除したゲーム（一覧の読み直しが削除の反映より先に返っても、出し直さない） */
  const deleted = useRef(new Set<string>());
  /** 少し前にこの画面で保存したゲーム（作った直後で一覧にまだ出てこなくても、消さずに残す） */
  const fresh = useRef(new Set<string>());

  const load = useCallback(async () => {
    try {
      // ゲームはラウンドの後に読む。間に自動で次の問題へ切り替わっても、ラウンドだけが新しくなって前の問題の表示が残らないように
      // （ラウンドのほうが古いだけなら、時間を過ぎているのでもう一度読み直す。#421）
      const [[r, g], u, t] = await Promise.all([
        api<RoundsResponse>("GET", "/admin/rounds").then(
          async (rounds) => [rounds, await api<GamesResponse>("GET", "/admin/games")] as const,
        ),
        api<UsersResponse>("GET", "/admin/users"),
        api<TokensResponse>("GET", "/admin/tokens"),
      ]);
      setRounds(mergeRounds(r.rounds));
      const labels = new Map(t.tokens.flatMap((tok) => (tok.userId ? [[tok.userId, tok.label] as const] : [])));
      setGames((prev) => mergeGames(prev, g.games, deleted.current, fresh.current));
      setMembers(
        u.users
          .map((user) => ({ user, label: labels.get(user.userId) }))
          .sort(
            (a, b) =>
              (a.label ?? "~").localeCompare(b.label ?? "~") || a.user.createdAt.localeCompare(b.user.createdAt),
          ),
      );
      setError(undefined);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [mergeRounds]);

  useEffect(() => {
    void load();
  }, [load]);
  // 回答数は答えの一覧から数えるが、一覧は少し遅れて反映される。「更新」では、すぐ取り直したうえで、
  // 少し後にもう一度取り直す（答えた直後に押しても、数が増えるように）
  const reloadTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(reloadTimer.current), []);
  useOnReload(
    useCallback(() => {
      void load();
      clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(() => void load(), RELOAD_AGAIN_MS);
    }, [load]),
  );

  const byId = useMemo(() => new Map(members.map((m) => [m.user.userId, m.user])), [members]);

  /** 保存したゲームを、一覧の読み直しを待たずに画面へ入れる（続けてほかの枠を選んでも、保存した内容から始める） */
  function saved(game: GameDto) {
    fresh.current.add(game.gameId);
    setTimeout(() => fresh.current.delete(game.gameId), FRESH_MS);
    setGames((prev) => sortGames([...(prev ?? []).filter((g) => g.gameId !== game.gameId), game]));
    reveal(game.status);
    void load();
  }

  const pickingGame = picking && games?.find((g) => g.gameId === picking.gameId);

  /** 開催・確定・取り消しなど。応答のゲームをすぐ画面に入れてから、一覧を読み直す */
  async function run(action: () => Promise<GameResponse | undefined>) {
    setBusy(true);
    try {
      const res = await action();
      if (res) saved(res.game);
      else await load();
    } catch (e) {
      alert(errorMessage(e));
      // ほかの幹事が先に変えていて断られたときは、今の状態を出す（#429）
      if (e instanceof ApiError && e.status === 409) await load();
    } finally {
      setBusy(false);
    }
  }

  const post = (g: GameDto, action: string) =>
    run(() => api<GameResponse>("POST", `/admin/games/${g.gameId}/${action}`));
  const confirmGame = async (g: GameDto) => {
    if (
      !(await confirmDialog(
        tr(`「${g.name}」を終了します。${confirmNote(g)}よろしいですか？`, `End “${g.name}”? ${confirmNote(g)}`),
      ))
    )
      return;
    return post(g, "confirm");
  };
  const stopGame = async (g: GameDto) => {
    if (
      !(await confirmDialog(
        tr(
          `「${g.name}」を中断して下書きに戻します。${g.format === "challenge" ? "参加は残りますが、回答者は選び直しになります。" : hasGameAnswers(g) ? "答えは残ります。" : ""}よろしいですか？`,
          `Pause “${g.name}” and return it to draft?${g.format === "challenge" ? " Entries are kept, but you’ll choose the responder again." : hasGameAnswers(g) ? " Answers are kept." : ""}`,
        ),
      ))
    )
      return;
    return post(g, "stop");
  };
  const unconfirmGame = async (g: GameDto) => {
    const redraw =
      g.format === "lottery"
        ? tr(
            "\n抽選の結果も消え、開始し直してもう一度終了すると引き直しになります（発表した後は取り消さないでください）。",
            "\nThe draw results are also removed, and starting and ending it again redraws (don’t undo after announcing).",
          )
        : "";
    if (
      !(await confirmDialog(
        tr(
          `「${g.name}」の終了を取り消して下書きに戻します。入ったポイントも消えます。${redraw}\nよろしいですか？`,
          `Undo ending “${g.name}” and return it to draft? The awarded points are removed.${redraw}`,
        ),
      ))
    )
      return;
    return post(g, "unconfirm");
  };
  const remove = async (g: GameDto) => {
    const note =
      g.status === "confirmed"
        ? tr("\n入ったポイントも消えます。", "\nThe awarded points are removed too.")
        : g.storedAnswerCount > 0
          ? tr("\n答えも消えます。", "\nThe answers are removed too.")
          : "";
    if (
      !(await confirmDialog(tr(`「${g.name}」を削除します。${note}\nよろしいですか？`, `Delete “${g.name}”?${note}`)))
    )
      return;
    return run(async () => {
      await api("DELETE", `/admin/games/${g.gameId}`);
      deleted.current.add(g.gameId);
      setGames((prev) => prev?.filter((x) => x.gameId !== g.gameId));
      return undefined;
    });
  };

  // 1 問ずつ出すラウンドは、問題と問題の間（出しているゲームが無い）も開催中として、ほかを開始させない
  const hasOpen = (games?.some((g) => g.status === "open") ?? false) || rounds.some((r) => r.status === "open");
  // 開催中のものがどちらの表示にあるか（タブに印を付け、見ていない方にあっても気づけるように）
  const liveRound = rounds.some((r) => r.status === "open");
  const liveSingle = games?.some((g) => g.status === "open" && !g.roundId) ?? false;
  const roundName = new Map(rounds.map((r) => [r.roundId, r.name]));
  const openRoundIds = new Set(rounds.filter((r) => r.status === "open").map((r) => r.roundId));
  // 「第 N ゲーム」は作成順の番号。新しいゲームを上にし、選んだ状態のゲームだけを出す。
  // ラウンドに入っているゲームは、「ラウンドのゲームも出す」を選んだときだけ出す
  const numbered = (games ?? []).map((game, i) => ({ game, number: i + 1 }));
  const listed = numbered.filter(({ game }) => withRounds || !game.roundId);
  const sorted = listed.filter(({ game }) => shown.has(game.status)).reverse();
  const inRoundCount = numbered.length - listed.length;
  const counts: Record<GameStatus, number> = { open: 0, draft: 0, confirmed: 0 };
  for (const item of view === "rounds" ? rounds : listed.map(({ game }) => game)) counts[item.status]++;
  // 前に隠した状態が残っていても気づけるよう、隠しているゲームの数を出す
  const hiddenCount = listed.length - sorted.length;
  const liveMark = (
    <span className="game-tab-live small" title={t("開催中", "Live")}>
      {t("開催中", "Live")}
    </span>
  );

  return (
    <section className="admin-games">
      <PageTitle en="Game" ja="ゲーム">
        <div className="title-actions">
          {/* 読み込みの前後で固定した行の高さが変わらないよう、ゲームが無くても出しておく */}
          <StatusFilter statuses={STATUSES} labels={statusLabels} counts={counts} shown={shown} onToggle={toggle} />
          {view === "rounds" ? (
            <button type="button" className="primary" onClick={() => setCreatingRound(true)}>
              {t("ラウンドを作る", "New round")}
            </button>
          ) : (
            <button type="button" className="primary" onClick={() => setEditing("new")}>
              {t("ゲームを作る", "New game")}
            </button>
          )}
        </div>
      </PageTitle>
      <nav className="tabs game-view-tabs" aria-label={t("表示の切り替え", "View")}>
        <NavLink to="/admin/games" end className={tabClass}>
          {t("ゲーム", "Games")}
          {liveSingle && liveMark}
        </NavLink>
        <NavLink to="/admin/games/rounds" className={tabClass}>
          {t("ラウンド", "Rounds")}
          {liveRound && liveMark}
        </NavLink>
      </nav>
      {error && <p className="error">{error}</p>}
      {view === "rounds" ? (
        games && (
          <RoundsSection
            rounds={rounds}
            games={games}
            shown={shown}
            hasOpen={hasOpen}
            creating={creatingRound}
            onCreateClose={() => setCreatingRound(false)}
            onEditGame={setEditing}
            onPreviewGame={setPreviewing}
            onChanged={load}
            onSaved={(round) => {
              roundsFresh.saved(round);
              setRounds((prev) => roundsFresh.merge(prev));
              reveal(round.status);
            }}
            onRemoved={(roundId) => {
              roundsFresh.removed(roundId);
              setRounds((prev) => roundsFresh.merge(prev));
            }}
          />
        )
      ) : (
        <GamesHead
          withRounds={withRounds}
          onWithRounds={changeWithRounds}
          inRoundCount={withRounds ? 0 : inRoundCount}
        />
      )}
      {view === "games" && games?.length === 0 && (
        <p className="muted">{t("まだゲームがありません。", "No games yet.")}</p>
      )}
      {view === "games" && hiddenCount > 0 && (
        <p className="muted small">{t(`${hiddenCount} 件を非表示にしています。`, `${hiddenCount} hidden.`)}</p>
      )}
      {view === "games" && listed.length > 0 && sorted.length === 0 && (
        <p className="muted">
          {shown.size === 0
            ? t("表示する状態を選んでください。", "Choose which statuses to show.")
            : t("選んだ状態のゲームはありません。", "No games with the chosen statuses.")}
        </p>
      )}
      {(view === "games" ? sorted : []).map(({ game: g, number }) => {
        // 開始・終了できない理由（下書きは開始、開催中は終了）。ボタンを押せなくし、理由をカードに文字で出す
        const problem =
          g.status === "draft"
            ? gameStartProblem(g, lang)
            : g.status === "open"
              ? // 代表チャレンジは、カードの中の「正解」「不正解」で終了する
                g.format === "challenge"
                ? undefined
                : gameConfirmProblem(g, lang)
              : undefined;
        const problemId = `game-problem-${g.gameId}`;
        return (
          <article key={g.gameId} className={`card game-card game-${g.status}`}>
            <header className="quiz-card-header">
              <span className="muted small">{t(`第 ${number} ゲーム`, `Game ${number}`)}</span>
              <span className="game-format small">
                <span aria-hidden="true">{FORMAT_ICON[g.format]} </span>
                {gameFormatLabel(g.format, lang)}
              </span>
              <span className={`status status-${g.status}`}>{t(...STATUS_LABEL[g.status])}</span>
              {g.status === "open" && hasGameAnswers(g) && (
                <span className="muted small">
                  {g.format === "keyword"
                    ? t(`正解 ${g.answerCount} 人`, `${g.answerCount} correct`)
                    : g.format === "lottery" || g.format === "challenge"
                      ? t(`参加 ${g.answerCount} 人`, `${g.answerCount} entered`)
                      : t(`回答 ${g.answerCount} 人`, `${g.answerCount} answered`)}
                </span>
              )}
              {g.confirmedAt && (
                <span className="muted small">
                  {t(`${formatRecentTime(g.confirmedAt)} に終了`, `Ended at ${formatRecentTime(g.confirmedAt)}`)}
                </span>
              )}
              {/* ラウンドに入っているゲームは、ラウンドで開始・終了する */}
              {g.roundId && (
                <span className="game-round-chip small">
                  {t(`ラウンド「${roundName.get(g.roundId) ?? ""}」`, `Round “${roundName.get(g.roundId) ?? ""}”`)}
                </span>
              )}
              {/* 進行のボタン（下書きは開始、開催中は同じ位置に終了）はカードの右上に置く */}
              {!g.roundId && g.status === "draft" && (
                <button
                  type="button"
                  className="primary game-start"
                  onClick={() => post(g, "open")}
                  disabled={busy || hasOpen || problem !== undefined}
                  aria-describedby={problem ? problemId : undefined}
                >
                  {t("開始", "Start")}
                </button>
              )}
              {!g.roundId && g.status === "open" && g.format !== "challenge" && (
                <button
                  type="button"
                  className="primary game-start"
                  onClick={() => confirmGame(g)}
                  disabled={busy || problem !== undefined}
                  aria-describedby={problem ? problemId : undefined}
                >
                  {t("終了", "End")}
                </button>
              )}
            </header>
            {problem && (
              <p id={problemId} className="game-problem small">
                <span aria-hidden="true">⚠ </span>
                {problem}
                {t("（「編集」から入れられます）", " (use Edit)")}
              </p>
            )}
            <h2 className="game-name">{g.name}</h2>
            {g.imageUrl && <img className="game-image" src={g.imageUrl} alt="" loading="lazy" />}
            {g.description && <p className="quiz-text game-description">{g.description}</p>}
            {hasGameChoices(g) ? (
              <ul className="quiz-admin-choices">
                {g.choices.map((ch) => (
                  <li key={ch.choiceId}>
                    <span className="game-choice-label">
                      {ch.imageUrl && <img className="game-choice-thumb" src={ch.imageUrl} alt="" loading="lazy" />}
                      {ch.text}
                    </span>
                    {g.format !== "majority" && (
                      <span className="muted small">
                        {g.format === "dobon" && ch.points === 0
                          ? t("外れ", "Miss")
                          : t(`${ch.points} 点`, pts(ch.points))}
                      </span>
                    )}
                    <span className="num">{t(`${ch.answerCount} 人`, people(ch.answerCount))}</span>
                  </li>
                ))}
                {g.format === "majority" && (
                  <li className="small game-number-correct">
                    {t(
                      `多数派に ${g.majorityPoints} 点・少数派に ${g.minorityPoints} 点`,
                      `Majority ${pts(g.majorityPoints)} · minority ${pts(g.minorityPoints)}`,
                    )}
                  </li>
                )}
              </ul>
            ) : hasGameRanks(g) ? (
              <>
                {g.format === "number" && (
                  <p className="small game-number-correct">
                    {t("正解の数: ", "Correct number: ")}
                    {g.correctNumber === undefined ? (
                      <span className="muted">
                        {t("未設定（「編集」で入れると終了できます）", "Not set (enter it in “Edit” to end it)")}
                      </span>
                    ) : (
                      <strong>{g.correctNumber}</strong>
                    )}
                    {g.overIsOut && <span className="muted">{t("（超えたらアウト）", " (over is out)")}</span>}
                  </p>
                )}
                {g.format === "vote" && (
                  <p className="small game-number-correct">
                    {t("投票した人に: ", "To each voter: ")}
                    <strong>{t(`${g.voterPoints} 点`, pts(g.voterPoints))}</strong>
                  </p>
                )}
                {g.format === "keyword" && (
                  <p className="small game-number-correct">
                    {t("合言葉: ", "Keyword: ")}
                    {g.keyword === undefined ? (
                      <span className="muted">{t("未設定", "Not set")}</span>
                    ) : (
                      <strong>{g.keyword}</strong>
                    )}
                    {g.keywordAliases.length > 0 && (
                      <>
                        {t("・別の正解: ", " · Also accepted: ")}
                        <strong>{g.keywordAliases.join(t("、", ", "))}</strong>
                      </>
                    )}
                    {t("・答えられる回数: ", " · Tries: ")}
                    <strong>
                      {g.keywordMaxAttempts === undefined
                        ? t("何度でも", "Unlimited")
                        : t(`${g.keywordMaxAttempts} 回`, String(g.keywordMaxAttempts))}
                    </strong>
                  </p>
                )}
                {g.ranks.length === 0 ? (
                  <p className="muted small">
                    {t(
                      "まだ点数の範囲がありません。「編集」で追加してください。",
                      "No points ranges yet. Add them in “Edit”.",
                    )}
                  </p>
                ) : (
                  <ul className="quiz-admin-choices">
                    {g.ranks.map((r) => (
                      <li key={r.from}>
                        <span>{formatRankRange(r, rankUnit(g.format), lang)}</span>
                        <span className="muted small">{t(`${r.points} 点`, pts(r.points))}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : g.format === "challenge" ? (
              <ChallengePanel game={g} busy={busy} run={run} />
            ) : g.slots.length === 0 ? (
              <p className="muted small">
                {t(
                  "まだ枠がありません。「編集」で枠（優勝・準優勝など）を追加してください。",
                  "No slots yet. Add slots (winner, runner-up, etc.) in “Edit”.",
                )}
              </p>
            ) : (
              <ul className="game-slots">
                {g.slots.map((s) => (
                  <li key={s.slotId}>
                    <div className="game-slot-head">
                      <strong>{s.name}</strong>
                      <span className="muted small">
                        {t(`${s.points} 点・${s.userIds.length} 人`, `${pts(s.points)} · ${people(s.userIds.length)}`)}
                      </span>
                      <button
                        type="button"
                        onClick={() => setPicking({ gameId: g.gameId, slotId: s.slotId })}
                        disabled={busy}
                        aria-label={t(`${s.name}の人を選ぶ`, `Choose people for ${s.name}`)}
                      >
                        {t("人を選ぶ", "Choose people")}
                      </button>
                    </div>
                    {s.userIds.length > 0 ? (
                      <p className="small game-slot-members">
                        {s.userIds
                          .map((id) => byId.get(id)?.displayName ?? t("（不明なユーザ）", "(unknown user)"))
                          .join(t("、", ", "))}
                      </p>
                    ) : (
                      <p className="muted small game-slot-members">{t("まだ選んでいません", "No one chosen yet")}</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div className="actions game-actions">
              {/* 削除（開催中は中断）はほかのボタンから離して左端に置く（押し間違えないように） */}
              {/* 開始中のラウンドのゲーム（1 問ずつ出すときは下書き・終了のものもある）は消せない */}
              {g.status !== "open" && !(g.roundId && openRoundIds.has(g.roundId)) && (
                <button type="button" className="danger game-actions-left" onClick={() => remove(g)} disabled={busy}>
                  {t("削除", "Delete")}
                </button>
              )}
              {!g.roundId && g.status === "open" && (
                <button type="button" className="game-actions-left" onClick={() => stopGame(g)} disabled={busy}>
                  {t("中断", "Pause")}
                </button>
              )}
              {!g.roundId && g.status === "confirmed" && (
                <button type="button" onClick={() => unconfirmGame(g)} disabled={busy}>
                  {t("終了を取り消す", "Undo end")}
                </button>
              )}
              <button type="button" onClick={() => setPreviewing(g)}>
                {t("プレビュー", "Preview")}
              </button>
              {hasGameAnswers(g) && g.storedAnswerCount > 0 && (
                <button type="button" onClick={() => setAnswers(g)}>
                  {t("回答者を見る", "Answers")}
                </button>
              )}
              <button type="button" onClick={() => setEditing(g)} disabled={busy}>
                {t("編集", "Edit")}
              </button>
            </div>
            {g.status === "draft" && hasOpen && (
              <p className="muted small">
                {t(
                  "開催中のゲームを終了するか中断すると、開始できます。",
                  "End or pause the live game to start this one.",
                )}
                {liveRound
                  ? t("（開催中のラウンドは「ラウンド」にあります）", " (the live round is under “Rounds”)")
                  : !shown.has("open") && t("（開催中のゲームは非表示にしています）", " (the live game is hidden)")}
              </p>
            )}
          </article>
        );
      })}
      {editing && (
        <GameFormDialog
          game={editing === "new" ? undefined : editing}
          onClose={() => setEditing(undefined)}
          onSaved={(game) => {
            setEditing(undefined);
            saved(game);
          }}
          onConflict={() => void load()}
        />
      )}
      {picking && pickingGame?.slots.some((s) => s.slotId === picking.slotId) && (
        <MemberPickerDialog
          game={pickingGame}
          slotId={picking.slotId}
          members={members}
          onClose={() => setPicking(undefined)}
          onSaved={(game) => {
            setPicking(undefined);
            saved(game);
          }}
          onConflict={() => void load()}
        />
      )}
      {answers && <GameAnswersDialog game={answers} onClose={() => setAnswers(undefined)} />}
      {previewing && (
        <GamePreviewDialog
          game={previewing}
          members={members.map((m) => m.user)}
          onClose={() => setPreviewing(undefined)}
        />
      )}
    </section>
  );
}

const tabClass = ({ isActive }: { isActive: boolean }) => (isActive ? "button active" : "button");

/** ゲームの表示の説明と、ラウンドに入っているゲームも出すかの切り替え */
function GamesHead(props: { withRounds: boolean; onWithRounds: (value: boolean) => void; inRoundCount: number }) {
  const t = useT();
  return (
    <>
      <p className="muted small">
        {t(
          "形式は「クイズ」「ドボン」「多数決」「数値予想」「投票」「合言葉」「抽選」「代表チャレンジ」「結果入力」から選べます（それぞれの説明は「ゲームを作る」に出ます）。「開始」と参加者の画面にお知らせが出ます（開催中にできるのは 1 問か 1 ラウンドのどちらか 1 つだけ）。「終了」でポイントが入ります。",
          "Choose a format: Quiz, Bust, Majority, Number guess, Vote, Keyword, Lottery, Challenge or Result entry (each is explained in “New game”). “Start” shows a notice on participants’ screens (only one game or one round can be live at a time). “End” awards the points.",
        )}
      </p>
      <div className="game-with-rounds">
        <SwitchField
          label={t("ラウンドに入っているゲームも出す", "Also show games in rounds")}
          checked={props.withRounds}
          onChange={props.onWithRounds}
        />
      </div>
      {props.inRoundCount > 0 && (
        <p className="muted small">
          {t(
            `ラウンドに入っているゲーム ${props.inRoundCount} 件は「ラウンド」で見られます。`,
            `${props.inRoundCount} ${props.inRoundCount === 1 ? "game is" : "games are"} in rounds (see “Rounds”).`,
          )}
        </p>
      )}
    </>
  );
}

/** 確定するときの確認の文（何にポイントが入るか） */
function confirmNote(g: GameDto): string {
  switch (g.format) {
    case "quiz":
      return tr(
        `終了すると答えの受付が終わり、選んだ答えの点数（${g.answerCount} 人）がポイントに入ります。`,
        `Answers close, and the points of each chosen answer (${people(g.answerCount)}) are awarded.`,
      );
    case "majority":
      return tr(
        `終了すると答えの受付が終わり、票の最も多い選択肢を選んだ人に ${g.majorityPoints} 点、最も少ない選択肢を選んだ人に ${g.minorityPoints} 点がポイントに入ります（回答 ${g.answerCount} 人）。`,
        `Answers close. Those who picked the most-voted answer get ${pts(g.majorityPoints)}, and those who picked the least-voted one get ${pts(g.minorityPoints)} (${people(g.answerCount)}).`,
      );
    case "dobon":
      return tr(
        `終了すると答えの受付が終わり、外れを選んでいない人（${g.answerCount} 人のうち）に、選んだ当たりの点数の合計がポイントに入ります。外れを選んだ人は 0 点です。`,
        `Answers close. Those who picked no misses (of ${people(g.answerCount)}) get the total points of their hits; those who picked a miss get 0.`,
      );
    case "number":
      return tr(
        `終了すると答えの受付が終わり、正解 ${g.correctNumber} に近い順の順位で点数（${g.answerCount} 人）がポイントに入ります。${g.overIsOut ? `正解を超えた人はアウト（0 点）です。` : ""}`,
        `Answers close, and points are awarded by how close each guess is to ${g.correctNumber} (${people(g.answerCount)}).${g.overIsOut ? " Guesses over it are out (0 points)." : ""}`,
      );
    case "vote":
      return tr(
        `終了すると投票の受付が終わり、得票の順位で選ばれた人（投票 ${g.answerCount} 人）にポイントが入ります。`,
        `Voting closes, and the people voted for get points by vote ranking (${g.answerCount} ${g.answerCount === 1 ? "vote" : "votes"}).`,
      );
    case "keyword":
      return tr(
        `終了すると受付が終わり、正解した順で点数（正解 ${g.answerCount} 人）がポイントに入ります。`,
        `Entries close, and points are awarded in the order of correct answers (${g.answerCount} correct).`,
      );
    case "lottery":
      return tr(
        `終了すると受付が終わり、参加した ${g.answerCount} 人から抽選して、当たった人にポイントが入ります。`,
        `Entries close, a draw is made from ${g.answerCount} ${g.answerCount === 1 ? "entrant" : "entrants"}, and the winners get points.`,
      );
    default:
      return g.slots.some((s) => s.userIds.length > 0)
        ? tr("終了すると、選んだ人にポイントが入ります。", "The chosen people get points.")
        : tr("まだ誰も選んでいません。", "No one has been chosen yet.");
  }
}

/**
 * 読み直した一覧を画面のゲームと合わせる。一覧の取得は保存の直後だと古い内容を返すことがあるので、
 * 画面の方が新しい（updatedAt が後の）ゲームはそのまま残す。この画面で削除したゲームは出さない。
 * fresh は少し前にこの画面で保存したゲーム
 */
function mergeGames(
  prev: GameDto[] | undefined,
  fetched: GameDto[],
  deleted: Set<string>,
  fresh: Set<string>,
): GameDto[] {
  const current = new Map((prev ?? []).map((g) => [g.gameId, g]));
  const merged = fetched
    .filter((g) => !deleted.has(g.gameId))
    .map((g) => {
      const mine = current.get(g.gameId);
      return mine && mine.updatedAt > g.updatedAt ? mine : g;
    });
  // この画面で保存した直後で、まだ一覧に出てこないゲーム（作ったばかり）も残す
  const ids = new Set(merged.map((g) => g.gameId));
  const missing = [...current.values()].filter((g) => !ids.has(g.gameId) && fresh.has(g.gameId));
  return sortGames([...merged, ...missing]);
}

/** 作った順（API の一覧と同じ） */
function sortGames(games: GameDto[]): GameDto[] {
  return games.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.gameId.localeCompare(b.gameId));
}
