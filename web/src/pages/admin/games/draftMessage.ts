import { type GameDto, type GamesResponse, hasGameAnswers } from "@partally/shared";
import { api } from "../../../api";
import { tr } from "../../../i18n";

/** 下書きに戻すと消える、答えか参加の数（代表チャレンジは、参加を取り消した人を除く） */
const erasedCount = (g: GameDto) =>
  !hasGameAnswers(g) ? 0 : g.format === "challenge" ? g.answerCount : g.storedAnswerCount;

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
  const ids = new Set(target.games.map((g) => g.gameId));
  const fresh = await api<GamesResponse>("GET", "/admin/games")
    .then((res) => res.games.filter((g) => ids.has(g.gameId)))
    .catch(() => target.games);
  const count = fresh.reduce((sum, g) => sum + erasedCount(g), 0);
  const entriesOnly = fresh.every((g) => g.format === "lottery" || g.format === "challenge");
  const what = entriesOnly ? tr("参加", "entries") : tr("答え", "answers");
  const erased = [
    ...(target.points ? [target.points] : []),
    ...(count > 0
      ? [
          target.round
            ? tr(`のべ ${count} 人分の${what}`, `${count} ${what} in total`)
            : tr(`${count} 人の${what}`, `${what} from ${count} ${count === 1 ? "person" : "people"}`),
        ]
      : []),
  ];
  const { name } = target;
  const all = target.round ? tr("全問を", " and all its questions") : "";
  const lines = [
    target.ended
      ? tr(
          `「${name}」の結果を消して、${all}下書きに戻します。`,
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
    (erased.length > 0 || target.redraw) && tr("元に戻せません。", "This can’t be undone."),
    tr("よろしいですか？", ""),
  ];
  return lines.filter(Boolean).join("\n");
}
