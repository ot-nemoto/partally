import { type AnnouncementRaceResponse, prizesByPosition, type StandingResponse } from "@partally/shared";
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
    const [{ positions }, prizes] = await Promise.all([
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

  // ホームでの発表で再生する、終了した時点までの全員の推移（#460）。順位の発表と再生の設定がどちらもオンで、終了した後だけ返す。
  // 計算は順位と同じものを使い回し、名前・ポイントは推移の伏せる設定に従う
  app.get("/me/standing/race", requireUser, async (c) => {
    const [settings, end] = await Promise.all([repo.getSettings(), repo.getEventEnd()]);
    if (!end || !settings.homeRankVisible || !settings.homeRaceVisible) return fail(c, 404, "not_found");
    const { userId } = c.get("user");
    const { ranking } = await loadStandings(settings, end.endedAt, userId);
    // 終了した後の出来事は推移に入っていないので、終わりを終了した時刻にする（そこから今までの平らな所を再生しない）。
    // 推移の最後の点（計算した時刻）と、終了した後に登録した人の始まりの点は、終了した時刻に寄せる
    const clipped = ranking.ranking.map((e) => ({
      ...e,
      history: [...e.history.filter((h) => h.at < end.endedAt), { at: end.endedAt, points: e.points }],
    }));
    const race = toParticipantRanking(
      { ranking: clipped, generatedAt: end.endedAt },
      settings.trendHideNames,
      settings.trendHidePoints,
    );
    // 参加者向けの一覧は、紐づけを解除した人と対象外の人を除いて並び順のまま作るので、同じ並びで自分の位置が分かる
    const index = ranking.ranking
      .filter((e) => e.status !== "unbound" && !e.excluded)
      .findIndex((e) => e.userId === userId);
    const me = index < 0 ? undefined : race.ranking[index]?.userId;
    return c.json({ ...race, ...(me !== undefined ? { me } : {}) } satisfies AnnouncementRaceResponse);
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
