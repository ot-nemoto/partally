import {
  type FinishRoundRequest,
  formatTimeLimit,
  type GameDto,
  type GameStatus,
  gameConfirmProblem,
  gameStartProblem,
  type NextQuestionRequest,
  type RoundDto,
  type RoundResponse,
  roundFinish,
  roundProgress,
  type StopRoundRequest,
} from "@partally/shared";
import { useState } from "react";
import { api, errorMessage } from "../../../api";
import { confirmDialog } from "../../../components/ConfirmDialog";
import { RoundTimer } from "../../../components/RoundTimer";
import { formatRecentTime } from "../../../format";
import { type Lang, tr, useLang, useT } from "../../../i18n";
import { ChallengePanel } from "./ChallengePanel";
import { backToDraftMessage, erasedByFinish } from "./draftMessage";

/**
 * ラウンドの操作（開始・次の問題へ・終了・ここで終了・下書きに戻す）と、その確認の文言・押せるかの決め方。
 * ラウンドの画面（Rounds.tsx）とスケジュールの画面（#381）で同じものを使う
 */

export const ROUND_STATUS_LABEL: Record<GameStatus, [ja: string, en: string]> = {
  draft: ["下書き", "Draft"],
  open: ["開催中", "Live"],
  confirmed: ["終了", "Ended"],
};

type Check = (game: GameDto, lang: Lang) => string | undefined;

export type RoundGameMarkKind = "open" | "answered" | "confirmed";

const ROUND_GAME_MARK_LABEL: Record<RoundGameMarkKind, [ja: string, en: string]> = {
  open: ["出題中", "Live"],
  answered: ["回答済", "Answered"],
  confirmed: ["終了", "Ended"],
};

/** ラウンドの中のゲームの並びに付ける印（Game とスケジュールの画面で同じものを出す） */
export function RoundGameMark({ mark }: { mark: RoundGameMarkKind | undefined }) {
  const t = useT();
  if (!mark) return null;
  return <span className={`status status-${mark} small`}>{t(...ROUND_GAME_MARK_LABEL[mark])}</span>;
}

/** ラウンドの今の様子（中のゲームから決める）。ボタンを出すか・押せるか・理由を決めるのに使う */
export interface RoundView {
  /** 入っているゲーム（出す順。見つからないゲームは除く） */
  games: GameDto[];
  sequential: boolean;
  /** 1 問ずつ出すときの位置（出している問題・次に出す問題・終了した数） */
  progress: ReturnType<typeof roundProgress<GameDto>>;
  /** 1 問ずつ出すラウンドの、問題と問題の間（時間になって答えを出している間（#482）か、前の版で問題だけを下書きに戻した状態。#417） */
  between: boolean;
  /** 時間になって答えを出している間（#482）。次の問題を出す時刻（revealEndsAt）までの残り時間を出す */
  revealing: boolean;
  /** 開始・終了できないゲームと理由（次の操作で開始・終了するゲームだけ） */
  problems: { gameId: string; text: string }[];
  /** 「開始」を出す */
  showStart: boolean;
  /** 「次の問題へ」を出す（1 問ずつ出すラウンドで、次の問題があるとき） */
  showNext: boolean;
  /** 「終了」を出す（1 問ずつ出すラウンドは、最後の問題を出しているときだけ） */
  showEnd: boolean;
  /** 途中で終える（「ここで終了」）ときの、中のゲームの分け方（#450） */
  finish: ReturnType<typeof roundFinish<GameDto>>;
  /** 「ここで終了」を出す（「終了」を押せないときで、ポイントが入る問題があるとき） */
  showFinish: boolean;
  /**
   * 中のゲームの並びに付ける印（出題中・回答済・終了）。1 問ずつ出している間と、途中で終えたラウンドで出す。
   * 回答済は、判定した（ポイントは次へ進むかラウンドの終了で入る）出題中の代表チャレンジ（#468）
   */
  markOf: (game: GameDto) => RoundGameMarkKind | undefined;
  /** 見出しの横に出す、問題の数か進み具合 */
  progressText: string;
}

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

export function roundView(r: RoundDto, allGames: GameDto[], lang: Lang): RoundView {
  const byId = new Map(allGames.map((g) => [g.gameId, g]));
  const games = r.gameIds.flatMap((id) => byId.get(id) ?? []);
  const sequential = r.mode === "sequential";
  const progress = roundProgress(games);
  const between = sequential && r.status === "open" && !progress.current;
  const revealing = between && r.revealEndsAt !== undefined && progress.done > 0 && progress.next !== undefined;
  // 開始・終了できないゲームと理由（下書きは開始、開始中は終了）。
  // 1 問ずつ出すときは、次の操作で終了する問題（今の問題）と開始する問題（次の問題）だけを見る
  const checks: [GameDto, Check][] = !sequential
    ? r.status === "draft"
      ? games.map((g) => [g, gameStartProblem])
      : r.status === "open"
        ? games.map((g) => [g, gameConfirmProblem])
        : []
    : r.status === "draft"
      ? games.slice(0, 1).map((g) => [g, gameStartProblem])
      : r.status === "open"
        ? [
            ...(progress.current ? [[progress.current, gameConfirmProblem] as [GameDto, Check]] : []),
            ...(progress.next ? [[progress.next, gameStartProblem] as [GameDto, Check]] : []),
          ]
        : [];
  const ja = lang === "ja";
  const problems = checks.flatMap(([g, check]) => {
    const p = check(g, lang);
    return p ? [{ gameId: g.gameId, text: ja ? `「${g.name}」: ${p}` : `“${g.name}”: ${p}` }] : [];
  });
  const showEnd = r.status === "open" && (!sequential || (progress.current !== undefined && !progress.next));
  const finish = roundFinish(games);
  // 途中で終えたラウンド（#450）は、終了した問題の数を出す
  const unplayed = r.status === "confirmed" ? finish.skipped.length : 0;
  return {
    games,
    sequential,
    progress,
    between,
    revealing,
    problems,
    showStart: r.status === "draft",
    showNext: sequential && r.status === "open" && progress.next !== undefined,
    showEnd,
    finish,
    showFinish:
      r.status === "open" && !(showEnd && problems.length === 0) && finish.done.length + finish.ends.length > 0,
    markOf: (g) => {
      if (g.status === "draft") return undefined;
      if (sequential && r.status === "open") return g.status === "open" && g.verdict ? "answered" : g.status;
      // 終了した直後は、ゲームの一覧が古く「開催中」のままのことがあるので、終了した問題にだけ付ける
      return unplayed > 0 && g.status === "confirmed" ? g.status : undefined;
    },
    progressText: unplayed
      ? ja
        ? `${games.length} 問中 ${games.length - unplayed} 問で終了`
        : `Ended after ${games.length - unplayed} of ${games.length} questions`
      : revealing
        ? ja
          ? `${games.length} 問中 ${progress.done} 問目の答えを出しています`
          : `Showing the answer to ${progress.done} of ${games.length}`
        : sequential
          ? roundProgressText(r.status, progress, games, lang)
          : ja
            ? `${r.gameIds.length} 問`
            : `${r.gameIds.length} questions`,
  };
}

/** できない理由の見出し（「開始できないゲームがあります」など） */
export function roundProblemTitle(r: RoundDto, view: RoundView): string {
  // 代表チャレンジの承認・判定を待っているだけなら、直すものは無い（#441）
  const { current } = view.progress;
  if (current?.format === "challenge" && view.problems.every((p) => p.gameId === current.gameId)) {
    return view.showNext
      ? tr("判定すると、次の問題へ進めます", "Judge the answer to move on")
      : tr("判定すると、終了できます", "Judge the answer to end the round");
  }
  return view.showNext && view.progress.current
    ? tr(
        "次へ進めないゲームがあります（各ゲームの「編集」から直せます）",
        "Some games block moving on (fix them with Edit on each game)",
      )
    : r.status === "draft" || view.between
      ? tr(
          "開始できないゲームがあります（各ゲームの「編集」から直せます）",
          "Some games can’t start yet (fix them with Edit on each game)",
        )
      : tr(
          "終了できないゲームがあります（各ゲームの「編集」から直せます）",
          "Some games can’t end yet (fix them with Edit on each game)",
        );
}

/** 下書きに戻すと引き直しになる、終了した抽選があるか（#420）。終了した直後はゲームの一覧が古く、抽選がまだ開催中に見えることがあるので、
 * ラウンドが終了していれば下書きでない抽選をすべて数える */
const hasDrawnLottery = (r: RoundDto, view: RoundView) =>
  view.games.some(
    (g) => g.format === "lottery" && (r.status === "confirmed" ? g.status !== "draft" : g.status === "confirmed"),
  );

/**
 * ラウンドの操作。どれも確認してから送り、保存したラウンドを onSaved に渡し、最後に onChanged で読み直す。
 * 送っている間は busy。失敗は alert で知らせる
 */
export function useRoundActions(props: { onSaved: (round: RoundDto) => void; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);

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
  const confirmed = async (message: string, then: () => Promise<void>) => {
    if (await confirmDialog(message)) await then();
  };

  const start = (r: RoundDto) =>
    confirmed(
      r.mode === "sequential"
        ? tr(
            `「${r.name}」を開始し、1 問目を参加者に出します。よろしいですか？`,
            `Start “${r.name}” and show the first question to participants?`,
          )
        : tr(
            `「${r.name}」を開始し、${r.gameIds.length} 問を参加者に出します。よろしいですか？`,
            `Start “${r.name}” and show ${r.gameIds.length} questions to participants?`,
          ),
      () => post(r, "open"),
    );
  /** 終了。1 問ずつ出すラウンドは、出している最後の問題とラウンドを終了する */
  const end = (r: RoundDto, view: RoundView) => {
    const last = view.sequential ? view.progress.current : undefined;
    return confirmed(
      last
        ? tr(
            `最後の問題「${last.name}」を終了してポイントを入れ、ラウンド「${r.name}」を終了します。よろしいですか？`,
            `End the last question “${last.name}”, award points, and end the round “${r.name}”?`,
          )
        : tr(
            `「${r.name}」の ${r.gameIds.length} 問をまとめて終了し、ポイントを入れます。よろしいですか？`,
            `End all ${r.gameIds.length} questions in “${r.name}” and award points?`,
          ),
      () => post(r, "confirm"),
    );
  };
  /** 次の問題へ。出している問題があれば、その終了と次の問題の開始を 1 回で行う */
  const nextQuestion = (r: RoundDto, view: RoundView) => {
    const { current, next } = view.progress;
    if (!next) return Promise.resolve();
    return confirmed(
      current
        ? tr(
            `「${current.name}」を終了してポイントを入れ、次の問題「${next.name}」を参加者に出します。よろしいですか？`,
            `End “${current.name}”, award points, and show the next question “${next.name}” to participants?`,
          )
        : tr(
            `次の問題「${next.name}」を参加者に出します。よろしいですか？`,
            `Show the next question “${next.name}” to participants?`,
          ),
      // 終えるつもりの問題を送り、ほかの端末で先に進められていたら断ってもらう
      () => post(r, "next", { currentGameId: current?.gameId ?? null } satisfies NextQuestionRequest),
    );
  };
  /** 途中で終える（「ここで終了」。#450）。そこまでの結果を残す。どの問題にポイントが入るかを確認に出す */
  const finish = async (r: RoundDto, view: RoundView) => {
    const { done, ends, drops, skipped } = view.finish;
    setBusy(true);
    const erased = await erasedByFinish(drops).finally(() => setBusy(false));
    const names = (games: GameDto[]) => games.map((g) => tr(`「${g.name}」`, `“${g.name}”`)).join(tr("", ", "));
    const lines = [
      done.length > 0 &&
        tr(
          `・終わった ${done.length} 問: ポイントはそのまま残ります`,
          `• ${done.length} already ended: points are kept`,
        ),
      ends.length > 0 &&
        tr(
          `・出している${names(ends)}: 今の答えで終了し、ポイントが入ります`,
          `• ${names(ends)}: ends with the current answers and awards points`,
        ),
      drops.length > 0 &&
        (erased
          ? tr(
              `・出している${names(drops)}: 終了できないので、ポイントは入らず、${erased}も消えます（元に戻せません）`,
              `• ${names(drops)}: can’t end, so no points, and this removes ${erased} (can’t be undone)`,
            )
          : tr(
              `・出している${names(drops)}: 終了できないので、ポイントは入りません`,
              `• ${names(drops)}: can’t end, so no points`,
            )),
      skipped.length > 0 &&
        tr(`・まだ出していない ${skipped.length} 問: 出さずに終わります`, `• ${skipped.length} not shown yet: skipped`),
    ].filter(Boolean);
    return confirmed(
      tr(
        `ラウンド「${r.name}」をここで終了します。\n${lines.join("\n")}\nよろしいですか？`,
        `End the round “${r.name}” here?\n${lines.join("\n")}`,
      ),
      // 見ている問題を送り、ほかの端末で先に進められていたら断ってもらう
      () => post(r, "finish", { currentGameId: view.progress.current?.gameId ?? null } satisfies FinishRoundRequest),
    );
  };
  /**
   * ラウンドと全問を下書きに戻す（開催中・終了のどちらからも）。答えと参加も消え、最初の状態になる（#452）。
   * 1 問ずつ出すラウンドで終了した問題があれば、そのポイントも消える（#417）
   */
  const toDraft = async (r: RoundDto, view: RoundView) => {
    const ended = r.status === "confirmed";
    const done = view.sequential ? view.progress.done : 0;
    setBusy(true);
    const message = await backToDraftMessage({
      name: r.name,
      ended,
      games: view.games,
      round: true,
      points: ended
        ? tr("入ったポイント", "the awarded points")
        : done > 0
          ? tr(
              `終了した ${done} 問で入ったポイント`,
              `the points from the ${done} ended ${done === 1 ? "question" : "questions"}`,
            )
          : undefined,
      redraw: hasDrawnLottery(r, view),
    }).finally(() => setBusy(false));
    return confirmed(message, () =>
      ended
        ? post(r, "unconfirm")
        : // 見ている問題を送り、ほかの端末で先に進められていたら断ってもらう（知らせていないポイントを消さない。#420）
          post(
            r,
            "stop",
            view.sequential
              ? ({ currentGameId: view.progress.current?.gameId ?? null } satisfies StopRoundRequest)
              : undefined,
          ),
    );
  };

  return { busy, run, start, end, nextQuestion, finish, toDraft };
}

/**
 * 1 問ずつ出すラウンドで、代表チャレンジを出しているときの承認・判定（#441）。出していなければ何も出さない。
 * ラウンドのカードとスケジュールの画面のダイアログで同じものを出す
 */
export function RoundChallenge(props: {
  round: RoundDto;
  view: RoundView;
  actions: ReturnType<typeof useRoundActions>;
}) {
  const { current } = props.view.progress;
  if (props.round.status !== "open" || !props.view.sequential || current?.format !== "challenge") return null;
  return <ChallengePanel key={current.gameId} game={current} busy={props.actions.busy} run={props.actions.run} />;
}

/**
 * ラウンドの見出し（状態・進み具合・終了の時刻・制限時間と、開始・終了・次の問題へのボタン）、残り時間、できない理由。
 * ラウンドのカードとスケジュールの画面のダイアログで同じものを出す
 */
export function RoundControls(props: {
  round: RoundDto;
  view: RoundView;
  actions: ReturnType<typeof useRoundActions>;
  /** ゲームかラウンドが開催中（開始できない） */
  hasOpen: boolean;
  /** 時間になったら読み直す（一覧を読むとサーバが終了する・次の問題に切り替える） */
  onTimeUp: () => Promise<void>;
}) {
  const { round: r, view, actions } = props;
  const t = useT();
  const { busy } = actions;
  const lang = useLang();
  const limitText = (seconds: number) => formatTimeLimit(seconds, lang);
  const { problems } = view;
  const problemId = `round-problem-${r.roundId}`;
  const describedBy = problems.length > 0 ? problemId : undefined;
  return (
    <>
      <header className="quiz-card-header">
        <span className={`status status-${r.status}`}>{t(...ROUND_STATUS_LABEL[r.status])}</span>
        <span className="muted small">{view.progressText}</span>
        {r.confirmedAt && (
          <span className="muted small">
            {t(`${formatRecentTime(r.confirmedAt)} に終了`, `Ended at ${formatRecentTime(r.confirmedAt)}`)}
          </span>
        )}
        {r.timeLimitSeconds !== undefined && r.status !== "open" && (
          <span className="muted small round-time-limit">
            {view.sequential
              ? t(
                  `1 問ごとの制限時間 ${limitText(r.timeLimitSeconds)}${r.revealSeconds ? `・答えを ${r.revealSeconds} 秒` : ""}`,
                  `${limitText(r.timeLimitSeconds)} limit per question${r.revealSeconds ? ` · answer for ${r.revealSeconds} sec` : ""}`,
                )
              : t(`制限時間 ${limitText(r.timeLimitSeconds)}`, `${limitText(r.timeLimitSeconds)} limit`)}
          </span>
        )}
        {view.showStart && (
          <button
            type="button"
            className="primary game-start"
            onClick={() => actions.start(r)}
            disabled={busy || props.hasOpen || r.gameIds.length === 0 || problems.length > 0}
            title={r.gameIds.length === 0 ? t("ゲームを入れてください", "Add games first") : undefined}
            aria-describedby={describedBy}
          >
            {t("開始", "Start")}
          </button>
        )}
        {view.showEnd && (
          <button
            type="button"
            className="primary game-start"
            onClick={() => actions.end(r, view)}
            disabled={busy || problems.length > 0}
            aria-describedby={describedBy}
          >
            {t("終了", "End")}
          </button>
        )}
        {view.showNext && (
          <button
            type="button"
            className="primary game-start"
            onClick={() => actions.nextQuestion(r, view)}
            disabled={busy || problems.length > 0}
            aria-describedby={describedBy}
          >
            {t("次の問題へ", "Next question")}
          </button>
        )}
      </header>
      {r.status === "open" &&
        (view.revealing && r.revealEndsAt ? (
          <RoundTimer endsAt={r.revealEndsAt} onTimeUp={props.onTimeUp} className="small" reveal />
        ) : (
          r.endsAt && (
            <RoundTimer endsAt={r.endsAt} onTimeUp={props.onTimeUp} className="small" toNext={view.showNext} />
          )
        ))}
      {problems.length > 0 && (
        <div id={problemId} className="game-problem small">
          <p>
            <span aria-hidden="true">⚠ </span>
            {roundProblemTitle(r, view)}
          </p>
          <ul>
            {problems.map((p) => (
              <li key={p.gameId}>{p.text}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/**
 * 開始中のラウンドをやめるときの操作。「下書きに戻す」（ポイントも答えも消える）と、「ここで終了」（そこまでの結果を残す。#450）。
 * ラウンドのカードとスケジュールの画面のダイアログで同じものを出す
 */
export function RoundStopButtons(props: {
  round: RoundDto;
  view: RoundView;
  actions: ReturnType<typeof useRoundActions>;
}) {
  const { round, view, actions } = props;
  const t = useT();
  if (round.status !== "open") return null;
  return (
    <>
      <button
        type="button"
        className="game-actions-left"
        onClick={() => actions.toDraft(round, view)}
        disabled={actions.busy}
      >
        {t("下書きに戻す", "Back to draft")}
      </button>
      {view.showFinish && (
        <button type="button" onClick={() => actions.finish(round, view)} disabled={actions.busy}>
          {t("ここで終了", "End here")}
        </button>
      )}
    </>
  );
}
