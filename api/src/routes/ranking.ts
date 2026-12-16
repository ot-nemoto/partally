import { prizesByPosition, type StandingResponse } from "@partally/shared";
import type { Hono } from "hono";
import { type Env, fail } from "../http.js";
import { toParticipantRanking } from "../scoring.js";
import type { AppContext } from "./context.js";

/** 管理画面のランキングの開始時刻の形（例: 2026-12-24T10:00:00.000Z、2026-12-24T19:00+09:00） */
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

export function registerRankingRoutes(app: Hono<Env>, ctx: AppContext) {
  const { repo, loadRanking, loadStandings, requireUser, toPrizeDto } = ctx;

  // 参加者に見せるランキング・推移。見せない設定のときは無いものとして扱う。
  // 合計・順位は写真・お気に入り・ゲームのすべてのポイントで出す（ホーム画面の表示設定とは別）
  app.get("/ranking", requireUser, async (c) => {
    const settings = await repo.getSettings();
    if (!settings.rankingVisible) return fail(c, 404, "not_found");
    const ranking = await loadRanking(settings);
    // 横棒だけなので推移は返さない
    const entries = ranking.ranking.map((e) => ({ ...e, history: [] }));
    return c.json(
      toParticipantRanking({ ...ranking, ranking: entries }, settings.rankingHideNames, settings.rankingHidePoints),
    );
  });

  app.get("/trend", requireUser, async (c) => {
    const settings = await repo.getSettings();
    if (!settings.trendVisible) return fail(c, 404, "not_found");
    return c.json(toParticipantRanking(await loadRanking(settings), settings.trendHideNames, settings.trendHidePoints));
  });

  // イベントを終了した後に、ホーム画面で発表する自分の順位と景品。終了していない間と、どちらも見せない設定のときは無いものとして扱う。
  // 順位は終了した時点のポイントで決まり、景品と同じく紐づけを解除した人を除いて数える
  app.get("/me/standing", requireUser, async (c) => {
    const [settings, end] = await Promise.all([repo.getSettings(), repo.getEventEnd()]);
    if (!end || !(settings.homeRankVisible || settings.homePrizeVisible)) return fail(c, 404, "not_found");
    const { userId } = c.get("user");
    const [positions, prizes] = await Promise.all([
      loadStandings(settings, end.endedAt, userId),
      settings.homePrizeVisible ? repo.listPrizes() : Promise.resolve([]),
    ]);
    const rank = positions.get(userId);
    const mine = rank === undefined ? [] : (prizesByPosition(prizes.map(toPrizeDto)).get(rank) ?? []);
    return c.json({
      ...(settings.homeRankVisible && rank !== undefined ? { rank } : {}),
      ...(settings.homePrizeVisible ? { prizes: mine } : {}),
    } satisfies StandingResponse);
  });

  // from（開始時刻）があれば、その時刻から後に入ったポイントだけで出す（#400）。形の正しくない時刻は 400
  app.get("/admin/ranking", async (c) => {
    const raw = c.req.query("from");
    let from: string | undefined;
    if (raw !== undefined && raw !== "") {
      // ISO 8601 の日時（タイムゾーン付き）だけを受ける。Date.parse は「1」なども日時として読むため、形を先に確かめる
      const time = ISO_DATETIME.test(raw) ? Date.parse(raw) : Number.NaN;
      if (Number.isNaN(time))
        return fail(c, 400, "bad_request", "from はタイムゾーン付きの ISO 8601 の日時で指定してください");
      from = new Date(time).toISOString();
    }
    return c.json(await loadRanking(await repo.getSettings(), from));
  });
}
