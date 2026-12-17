import { type GameDto, type GamesResponse, hasGameAnswers } from "@partally/shared";
import { api } from "../../../api";
import { tr } from "../../../i18n";

/** 下書きに戻すと消える、答えか参加の数（代表チャレンジは、参加を取り消した人を除く） */
const erasedCount = (g: GameDto) =>
  !hasGameAnswers(g) ? 0 : g.format === "challenge" ? g.answerCount : g.storedAnswerCount;

/** 今のゲームを読み直す（画面の数は、開いたときのままのことがある）。読めなければ、画面のものを返す */
const refreshGames = (games: GameDto[]) => {
  const ids = new Set(games.map((g) => g.gameId));
  return api<GamesResponse>("GET", "/admin/games")
    .then((res) => res.games.filter((g) => ids.has(g.gameId)))
    .catch(() => games);
};

/** 消える答え・参加の数の文（例: 3 人の答え）。1 件も無ければ undefined */
function erasedAnswers(games: GameDto[], total: boolean) {
  const count = games.reduce((sum, g) => sum + erasedCount(g), 0);
  if (count === 0) return undefined;
  const answered = games.filter(hasGameAnswers);
  const entries = answered.every((g) => g.format === "lottery" || g.format === "challenge");
  const what = entries ? tr("参加", count === 1 ? "entry" : "entries") : tr("答え", count === 1 ? "answer" : "answers");
  return total
    ? tr(`のべ ${count} 人分の${what}`, `${count} ${what} in total`)
    : tr(`${count} 人の${what}`, `${count} ${what}`);
}

/** 「ここで終了」で、終了できずに下書きに戻る問題の、消える答えの文（#452）。消えるものが無ければ undefined */
export const erasedByFinish = async (drops: GameDto[]) =>
  drops.length === 0 ? undefined : erasedAnswers(await refreshGames(drops), drops.length > 1);

/**
 * 下書きに戻すときの確認の文（#452）。答えと参加が消えて元に戻せないことを、今の数を読み直して知らせる
 * （画面の数は、開いたときのままのことがある）。読み直せなければ、画面の数で出す。ゲーム 1 つとラウンドで共通
 */
export async function backToDraftMessage(target: {
  name: string;
  /** 終了しているか（いなければ開催中） */
  ended: boolean;
  /** 戻すゲーム（ラウンドなら中の全問） */
  games: GameDto[];
  round?: boolean;
  /** 消えるポイントがあるときの、その文の中での呼び方（例: 入ったポイント） */
  points?: string;
  /** 終了した抽選があり、引き直しになるか */
  redraw: boolean;
}): Promise<string> {
  const fresh = await refreshGames(target.games);
  const answers = erasedAnswers(fresh, target.round === true);
  // 結果入力だけなら、選んだ人は残り、終了し直せば同じポイントが入る
  const picksOnly = !fresh.some(hasGameAnswers);
  const erased = [...(target.points ? [target.points] : []), ...(answers ? [answers] : [])];
  const { name } = target;
  const all = target.round ? tr("全問を", " and all its questions") : "";
  const lines = [
    target.ended
      ? tr(
          `「${name}」の${picksOnly ? "終了をやめて" : "結果を消して"}、${all}下書きに戻します。`,
          `Clear the results of “${name}” and return it${all} to draft?`,
        )
      : tr(`「${name}」の開催をやめて、${all}下書きに戻します。`, `Stop “${name}” and return it${all} to draft?`),
    erased.length > 0 && tr(`${erased.join("と、")}が消えます。`, `This removes ${erased.join(" and ")}.`),
    fresh.some((g) => g.format === "challenge" && g.responderId !== undefined) &&
      tr("代表チャレンジの回答者と判定も消えます。", "Challenge responders and verdicts are also cleared."),
    target.redraw &&
      tr(
        "抽選の結果も消え、やり直すと引き直しになります（発表した後は下書きに戻さないでください）。",
        "The draw results are also removed, and running it again redraws (don’t do this after announcing).",
      ),
    picksOnly && tr("選んだ人は残ります。", "The people you picked are kept."),
    !picksOnly && (erased.length > 0 || target.redraw) && tr("元に戻せません。", "This can’t be undone."),
    tr("よろしいですか？", ""),
  ];
  return lines.filter(Boolean).join("\n");
}
