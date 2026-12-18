import type { GameRevealDto } from "@partally/shared";
import { useT } from "../i18n";
import { MajorityCounts } from "./GameResultCharts";

/**
 * 終わったゲームの答え（幹事が入れた文章と画像。#481。多数決は多数派・少数派と選択肢ごとの人数も。#487）。参加者のゲームの画面で、ゲームが終わった後に出す。
 * プレビュー（管理画面）でも同じ見た目で出す
 */
export function GameReveals(props: { reveals: GameRevealDto[]; roundName?: string }) {
  const t = useT();
  const { reveals, roundName } = props;
  if (reveals.length === 0) return null;
  // 1 問だけなら問題の名前を見出しにし、ラウンドなら問題ごとに名前を付ける
  const single = reveals.length === 1 && roundName === undefined;
  return (
    <section className="card game-reveals" aria-label={t("答え", "Answers")}>
      <h2>
        {single
          ? t(`答え: ${reveals[0]!.name}`, `Answer: ${reveals[0]!.name}`)
          : roundName
            ? t(`答え: ${roundName}`, `Answers: ${roundName}`)
            : t("答え", "Answers")}
      </h2>
      {reveals.map((r) => (
        <article key={r.gameId} className="game-reveal">
          {!single && <h3>{r.name}</h3>}
          {r.majorityResult && (
            <p className="game-reveal-majority">
              <strong>{r.majorityResult}</strong>
            </p>
          )}
          {r.choiceCounts && <MajorityCounts game={r} />}
          {r.answerText && <p className="game-reveal-text">{r.answerText}</p>}
          {r.answerImageUrl && (
            <img className="game-image" src={r.answerImageUrl} alt={t("答えの画像", "Answer image")} />
          )}
        </article>
      ))}
    </section>
  );
}
