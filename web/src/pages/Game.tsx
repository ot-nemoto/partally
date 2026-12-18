import {
  type CurrentGameDto,
  type GameAnswerResponse,
  type GameCandidatesResponse,
  type GameRevealsResponse,
  isGameAnswered,
} from "@partally/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, api, errorMessage } from "../api";
import { GameReveals } from "../components/GameReveals";
import { type GameAnswerBody, GameView } from "../components/GameView";
import { useParticipant } from "../components/ParticipantLayout";
import { RoundTimer } from "../components/RoundTimer";
import { useT } from "../i18n";

/** 最後に出していたゲーム（終わった後に、その答えを読むため。#481）を、読み込み直しても覚えておくキー */
const LAST_GAMES_KEY = "partally.lastGameIds";

function rememberGameIds(ids: string) {
  try {
    sessionStorage.setItem(LAST_GAMES_KEY, ids);
  } catch {
    // 保存できない（プライベートブラウズなど）ときは、サーバがいちばん最近終わったものを探す
  }
}

function rememberedGameIds() {
  try {
    return sessionStorage.getItem(LAST_GAMES_KEY) ?? "";
  } catch {
    return "";
  }
}

/**
 * 開催中のゲーム（中身は GameView）。ラウンドなら名前の下に全問を順に並べ、1 問ずつ答える。
 * ラウンドでは進み具合（決定済み・未決定の数）を出し、決定したら次の決定していない問題へ送る（#407）。
 * 答えは API に送り、終わったらそのことを伝える
 */
export function Game() {
  const { games, round, endsAt, revealEndsAt, reloadUser, refreshGames } = useParticipant();
  const t = useT();
  // 見ている間に終わったら、そのことを伝える。制限時間で終わったときは、時間になったことも伝える
  const seen = useRef(false);
  const lastEndsAt = useRef<string | undefined>(undefined);
  const [ended, setEnded] = useState<"ended" | "timeUp">();
  /** 選んだのに「決定」していない問題（ラウンドの進み具合に使う） */
  const [undecided, setUndecided] = useState<ReadonlySet<string>>(() => new Set());
  const listRef = useRef<HTMLOListElement>(null);
  /**
   * 決定した問題。描き直しの後で、次の決定していない問題（後ろに無ければ前の問題）を画面に入れる。全部決定したら動かさない。
   * 決定した問題に「対応済み」が出て高さが変わってから送るためと、続けて決定して応答が遅れて返っても、
   * 決定済みの問題へ戻らないよう、そのときの最新の問題の一覧で次を決めるため
   */
  const [decided, setDecided] = useState<string>();
  useEffect(() => {
    if (!decided || !games) return;
    setDecided(undefined);
    const i = games.findIndex((g) => g.gameId === decided);
    const rest = [...games.slice(i + 1), ...games.slice(0, Math.max(i, 0))];
    const next = rest.find((g) => isGameAnswered(g) === false);
    if (!next) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    listRef.current
      ?.querySelector(`[data-game-id="${CSS.escape(next.gameId)}"]`)
      ?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }, [decided, games]);
  const changeUndecided = useCallback((gameId: string, value: boolean) => {
    setUndecided((prev) => {
      if (prev.has(gameId) === value) return prev;
      const next = new Set(prev);
      if (value) next.add(gameId);
      else next.delete(gameId);
      return next;
    });
  }, []);

  useEffect(() => {
    if (games && games.length > 0) {
      seen.current = true;
      lastEndsAt.current = endsAt;
      setEnded(undefined);
    } else if (games && seen.current) {
      const timeUp = lastEndsAt.current !== undefined && Date.parse(lastEndsAt.current) <= Date.now();
      setEnded(timeUp ? "timeUp" : "ended");
      reloadUser();
    }
  }, [games, endsAt, reloadUser]);

  // 終わったら、最後に出していたゲームの答え（幹事が入れたもの）を 1 回だけ読んで、次のゲームが始まるまで出す（#481）
  const empty = games !== undefined && games.length === 0;
  const shownIds = games?.map((g) => g.gameId).join(",") ?? "";
  const [reveals, setReveals] = useState<GameRevealsResponse>();
  useEffect(() => {
    if (shownIds) rememberGameIds(shownIds);
  }, [shownIds]);
  useEffect(() => {
    setReveals(undefined);
    if (!empty) return;
    let cancelled = false;
    const ids = rememberedGameIds();
    api<GameRevealsResponse>("GET", ids ? `/game/reveals?ids=${encodeURIComponent(ids)}` : "/game/reveals").then(
      (res) => {
        if (!cancelled) setReveals(res);
      },
      // 読めなければ答えを出さない（終わったことは伝えている）
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [empty]);

  if (games === undefined) return <p className="muted">{t("読み込み中…", "Loading…")}</p>;

  if (games.length === 0) {
    return (
      <>
        <h1>{t("ゲーム", "Game")}</h1>
        {/* 1 問ずつ出すラウンドで答えを出している間は、次の問題までの残り時間を出し、時間になったら読み直す（#482） */}
        {revealEndsAt && <RoundTimer endsAt={revealEndsAt} onTimeUp={refreshGames} reveal />}
        <section className="card">
          <p>
            {revealEndsAt
              ? reveals?.reveals.length
                ? t(
                    "時間になりました。次の問題が出るまで、答えを確かめてください。",
                    "Time’s up. Check the answer before the next question.",
                  )
                : t(
                    "時間になりました。次の問題が出るまでお待ちください。",
                    "Time’s up. Please wait for the next question.",
                  )
              : ended === "timeUp"
                ? t(
                    "時間になったので終わりました。結果の発表をお待ちください。",
                    "Time’s up, so it’s over. Please wait for the results.",
                  )
                : ended
                  ? t("終わりました。結果の発表をお待ちください。", "It’s over. Please wait for the results.")
                  : t("今は開催中のゲームはありません。", "No game is running right now.")}
          </p>
          <Link to="/">{t("ホームへ", "Back to home")}</Link>
        </section>
        {reveals && <GameReveals reveals={reveals.reveals} roundName={reveals.round?.name} />}
      </>
    );
  }

  // 1 問ずつ出すラウンドでは round が無く、問題が直接切り替わるので、key で作り直して前の問題の表示を残さない
  // 制限時間があれば残り時間を出し、時間になったら読み直す（サーバがラウンドを終了する・次の問題に切り替える）
  const timer = endsAt && <RoundTimer endsAt={endsAt} onTimeUp={refreshGames} />;
  if (!round) {
    return (
      <>
        {timer}
        <GameItem key={itemKey(games[0]!)} game={games[0]!} />
      </>
    );
  }
  // 答える問題（結果入力などを除く）の数と、決定済みの数。ほかの画面のお知らせと同じ数え方
  const answerable = games.map(isGameAnswered).filter((a) => a !== undefined);
  const done = answerable.filter(Boolean).length;
  const undecidedCount = games.filter((g) => undecided.has(g.gameId)).length;

  return (
    <>
      <h1>{round.name}</h1>
      {timer}
      {answerable.length > 0 && (
        <p className="round-progress" aria-live="polite">
          {t(`${answerable.length} 問中 ${done} 問 決定済み`, `${done} of ${answerable.length} submitted`)}
          {undecidedCount > 0 && (
            <span className="round-progress-undecided">
              {t(`・未決定 ${undecidedCount} 問`, ` · ${undecidedCount} not submitted`)}
            </span>
          )}
        </p>
      )}
      <ol className="round-games" ref={listRef}>
        {games.map((game, i) => (
          <li key={itemKey(game)} className="round-game" data-game-id={game.gameId}>
            <GameItem game={game} number={i + 1} onUndecidedChange={changeUndecided} onDecided={setDecided} />
          </li>
        ))}
      </ol>
    </>
  );
}

/** 下書きに戻して開始し直した問題は、前の入力や表示を残さないよう作り直す（#452） */
const itemKey = (game: CurrentGameDto) => `${game.gameId}:${game.openedAt ?? ""}`;

/** 1 問分。送っている間・誤りは問題ごとに持つ */
function GameItem(props: {
  game: CurrentGameDto;
  number?: number;
  /** ラウンドのとき: 選んだのに決定していないかが変わった */
  onUndecidedChange?: (gameId: string, undecided: boolean) => void;
  /** ラウンドのとき: 答え済みになった */
  onDecided?: (gameId: string) => void;
}) {
  const { game, onUndecidedChange } = props;
  const { setGame, refreshGames } = useParticipant();
  const [sending, setSending] = useState<string>();
  const [error, setError] = useState<string>();
  const gameId = game.gameId;
  // 投票の候補を読み直さないよう、同じ関数を渡し続ける
  const changeUndecided = useCallback(
    (value: boolean) => onUndecidedChange?.(gameId, value),
    [gameId, onUndecidedChange],
  );
  const loadCandidates = useCallback(
    async () => (await api<GameCandidatesResponse>("GET", `/game/${gameId}/candidates`)).candidates,
    [gameId],
  );

  async function answer(body: GameAnswerBody, key: string): Promise<GameAnswerResponse | undefined> {
    setSending(key);
    setError(undefined);
    try {
      const res = await api<GameAnswerResponse>("PUT", `/game/${gameId}/answer`, body);
      setGame(res.game);
      if (isGameAnswered(res.game)) props.onDecided?.(gameId);
      return res;
    } catch (e) {
      // もう終わっていた: 次の確認を待たずに読み直し、「終わりました」か、1 問ずつ出すラウンドなら次の問題に切り替える（#421）。
      // 別の端末などで先に答えていた: 今の答えを読み直して見せる
      if (e instanceof ApiError && (e.code === "game_closed" || e.code === "already_answered")) await refreshGames();
      else setError(errorMessage(e));
    } finally {
      setSending(undefined);
    }
  }

  return (
    <GameView
      game={game}
      number={props.number}
      sending={sending}
      error={error}
      onAnswer={answer}
      loadCandidates={loadCandidates}
      onClosed={refreshGames}
      onUndecidedChange={props.onUndecidedChange && changeUndecided}
    />
  );
}
