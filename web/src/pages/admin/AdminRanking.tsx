import type { RankingResponse } from "@partally/shared";
import { useState } from "react";
import { PageTitle } from "../../components/PageTitle";
import { RankingBars } from "../../components/RankingBars";
import { RankingFrom, RankingFromNote } from "../../components/RankingFrom";
import { RankingRace } from "../../components/RankingRace";
import { usePrizes } from "../../hooks/usePrizes";
import { useRanking, useRankingFrom } from "../../hooks/useRanking";
import { useT } from "../../i18n";

/**
 * 今のポイントの高い順に、順位・名前・ポイントと、ポイントに比例した横棒を並べる（推移は Trend 画面）。
 * 「再生」で、順位の移り変わりを横棒のアニメーションで見せる
 */
export function AdminRanking() {
  const t = useT();
  // 開始時刻を入れると、その時刻から後に入ったポイントだけで出す（#400）
  const rankingFrom = useRankingFrom();
  const { data, error: rankingError } = useRanking(rankingFrom.from, rankingFrom.loaded);
  const error = rankingFrom.error ?? rankingError;
  /** 再生中のデータ。押した時点のものを使い、直前に変えた開始時刻の結果が後から届いても再生を止めない */
  const [race, setRace] = useState<RankingResponse>();
  // 各行にその順位の景品を添える。読めなくてもランキングは出す
  const { prizes } = usePrizes("/admin/prizes");

  return (
    <section className="ranking">
      <PageTitle en="Ranking" ja="ランキング">
        <div className="title-actions">
          {!race && <RankingFrom time={rankingFrom.time} onChange={(time) => void rankingFrom.setTime(time)} />}
          {!race && data && data.ranking.length > 0 && (
            <button type="button" onClick={() => setRace(data)}>
              {t("▶ 推移を再生", "▶ Play the race")}
            </button>
          )}
        </div>
      </PageTitle>
      {error && <p className="error">{error}</p>}
      {!race && <RankingFromNote from={data?.from} prizes />}
      {data && data.ranking.length === 0 && (
        <p className="muted">{t("まだ参加者がいません。", "No participants yet.")}</p>
      )}
      {race && <RankingRace data={race} onClose={() => setRace(undefined)} />}
      {!race && data && data.ranking.length > 0 && (
        // 景品は全期間の順位で渡すので、開始時刻を指定している間は添えない
        <RankingBars ranking={data.ranking} showStatus prizes={data.from ? undefined : prizes} />
      )}
    </section>
  );
}
