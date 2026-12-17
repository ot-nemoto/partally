import { type AnnouncementRaceResponse, ordinal, type Rules, type StandingResponse } from "@partally/shared";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { AnnouncementDialog } from "../components/AnnouncementDialog";
import { CaptureButtons } from "../components/CaptureButtons";
import { useParticipant } from "../components/ParticipantLayout";
import { PrizeImage } from "../components/PrizeChips";
import { useLang, useNames, useT } from "../i18n";
import { subscribeQueue } from "../photos/queue";

/** 自分の順位・景品を読めなかったときに、取り直すまでの間（この回数だけ取り直す） */
const STANDING_RETRY_MS = [3_000, 6_000, 12_000];

/** 発表を自動で開いたことを覚えておく localStorage のキー（終了した時刻と参加者ごと。#460） */
const announcedKey = (endedAt: string, userId: string) => `partally:announced:${endedAt}:${userId}`;

/** この端末で、この発表をもう見せたか（覚えられない設定のブラウザでは、まだ見せていないことにする） */
function announced(endedAt: string, userId: string) {
  try {
    return localStorage.getItem(announcedKey(endedAt, userId)) !== null;
  } catch {
    return false;
  }
}

/** この発表を見せたことを覚える。推移を読んでいる間に画面を離れたときは、まだ見せていないので覚えない */
function markAnnounced(endedAt: string, userId: string) {
  try {
    localStorage.setItem(announcedKey(endedAt, userId), "1");
  } catch {
    // 覚えられなくても、発表は見せる
  }
}

/** 推移をこれより長く待たない。通信が止まっても、順位だけは出す */
const RACE_TIMEOUT_MS = 15_000;

export function Home() {
  const tn = useNames();
  const { user, rules, reloadUser } = useParticipant();
  const t = useT();

  // 他の画面にいる間に承認された分などを反映する
  useEffect(reloadUser, [reloadUser]);

  // 送信が終わったらアップロード数を取り直す（サーバ側の登録が少し遅れることがある）
  useEffect(() => {
    let previous = 0;
    return subscribeQueue((s) => {
      if (s.waiting < previous) setTimeout(reloadUser, 1500);
      previous = s.waiting;
    });
  }, [reloadUser]);

  const points = (n: number) => t(`${n} ポイント`, n === 1 ? "1 point" : `${n} points`);
  const sep = t("・", " · ");

  return (
    <>
      <section className="card profile">
        <p className="epithet">〈{tn.epithet(user.epithet)}〉</p>
        <p className="name">{user.name}</p>
      </section>
      <HomeStanding rules={rules} userId={user.userId} />
      <CaptureButtons />
      <section className="card">
        {/* ポイント・クイズ・ゲームの点数を伏せている間は出さない（API からも返らない） */}
        {rules.showPoints && (
          <p className="points">
            <span className="points-value">{user.points}</span>
            <span className="points-unit">{t("ポイント", user.points === 1 ? "point" : "points")}</span>
          </p>
        )}
        <dl className="stats">
          <div>
            <dt>{t("公開中の写真", "Public photos")}</dt>
            <dd>{user.approvedCount}</dd>
          </div>
          {rules.showPoints && (
            <div>
              <dt>{t("お気に入りに選ばれた", "Favorited by others")}</dt>
              <dd>{user.favoritesReceived}</dd>
            </div>
          )}
          {rules.showGamePoints && (
            <div>
              <dt>{t("ゲームの点数", "Game points")}</dt>
              <dd>{user.gamePoints}</dd>
            </div>
          )}
        </dl>
        {rules.showGamePoints && user.gameAwards && user.gameAwards.length > 0 && (
          <ul className="game-awards">
            {user.gameAwards.map((a, i) => (
              // 同じゲーム・枠の組は 1 人に 1 つだけだが、名前が同じゲームもあり得るので順番を混ぜる
              // biome-ignore lint/suspicious/noArrayIndexKey: 並びは確定した順で、途中に増えたりしない
              <li key={i}>
                <span>
                  {a.gameName} <strong>{a.slotName}</strong>
                </span>
                <span className="game-award-points">+{a.points}</span>
              </li>
            ))}
          </ul>
        )}
        {(rules.showPoints || rules.showGamePoints) && (
          <p className="muted small">
            {rules.showPoints && (
              <>
                {t(`写真 1 枚公開で ${points(rules.uploadPoints)}`, `Each public photo: ${points(rules.uploadPoints)}`)}
                {rules.favoritePoints > 0 &&
                  sep +
                    t(
                      `お気に入りに 1 回選ばれると ${points(rules.favoritePoints)}`,
                      `each favorite you receive: ${points(rules.favoritePoints)}`,
                    )}
                {/* 選べないとき（受付終了・上限 0）は、選んだときの点数を案内しない */}
                {rules.favoritesEnabled &&
                  rules.favoriteLimit > 0 &&
                  rules.favoriteGivenPoints > 0 &&
                  sep +
                    t(
                      `お気に入りを 1 枚選ぶと ${points(rules.favoriteGivenPoints)}`,
                      `each favorite you give: ${points(rules.favoriteGivenPoints)}`,
                    )}
              </>
            )}
            {rules.showGamePoints &&
              `${rules.showPoints ? sep : ""}${t(
                "ゲーム（クイズを含む）は結果が決まると、選んだ答えや入った枠の点数が入ります",
                "games (including quizzes) award points when the results are final",
              )}`}
          </p>
        )}
        {rules.favoritesEnabled && (
          <p className="muted small">
            {t(
              `お気に入り：${user.favoritesGiven} / ${rules.favoriteLimit} 枚選択中（「みんなの写真」で ♡ を押して選べます）`,
              `Favorites: ${user.favoritesGiven} / ${rules.favoriteLimit} chosen (tap ♡ in “Everyone”)`,
            )}
          </p>
        )}
      </section>
      <p className="small privacy-link">
        <Link to="/privacy">{t("データの扱い", "How we handle your data")}</Link>
      </p>
    </>
  );
}

/**
 * イベントを終了した後、設定（既定はオン）でオンにしている項目だけ、自分の順位とその順位の景品を見せる。
 * 設定が変わったら取り直す（API も、終了していないかオフなら返さない）。
 * 順位を発表し、推移の再生もオンなら、この端末で初めて見たときに発表のダイアログを自動で開く（#460）。
 * ダイアログを閉じるまでは、カードを出さない（再生の前に順位が分からないように）
 */
function HomeStanding({ rules, userId }: { rules: Rules; userId: string }) {
  const t = useT();
  const lang = useLang();
  const [standing, setStanding] = useState<StandingResponse>();
  const enabled = rules.eventEndedAt !== undefined && (rules.homeRankVisible || rules.homePrizeVisible);
  // 終了した時刻・設定・参加者が変わったら取り直す（見せないときは空）
  const requestKey = enabled
    ? [rules.eventEndedAt, rules.homeRankVisible, rules.homePrizeVisible, userId].join("|")
    : "";

  /** 発表のダイアログ（推移を読んでいる間は loading。読めなければ race 無しで順位だけを出す） */
  const [announce, setAnnounce] = useState<"loading" | { race?: AnnouncementRaceResponse }>();
  const raceEnabled = rules.homeRankVisible && rules.homeRaceVisible === true;
  const openAnnouncement = useCallback(() => {
    setAnnounce("loading");
    let settled = false;
    const settle = (next: { race?: AnnouncementRaceResponse }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      setAnnounce((prev) => prev && next);
    };
    const timer = setTimeout(() => settle({}), RACE_TIMEOUT_MS);
    api<AnnouncementRaceResponse>("GET", "/me/standing/race")
      .then((race) => settle({ race }))
      .catch(() => settle({}));
  }, []);

  useEffect(() => {
    setStanding(undefined);
    setAnnounce(undefined);
    if (!requestKey) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // 読めなかったとき（混み合っている・設定が変わった直後の 404 など）は出さず、間をあけて取り直す
    const load = (attempt: number) =>
      api<StandingResponse>("GET", "/me/standing")
        .then((res) => active && setStanding(res))
        .catch(() => {
          const delay = STANDING_RETRY_MS[attempt];
          if (active && delay !== undefined) timer = setTimeout(() => void load(attempt + 1), delay);
        });
    void load(0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [requestKey]);

  // 順位が分かったら、この端末で初めてなら発表を開く
  const endedAt = rules.eventEndedAt;
  const autoOpen = enabled && raceEnabled && standing?.rank !== undefined && endedAt !== undefined;
  useEffect(() => {
    if (autoOpen && endedAt && !announced(endedAt, userId)) openAnnouncement();
  }, [autoOpen, endedAt, userId, openAnnouncement]);
  // 見せた時点で覚える（読み込み直したり、ほかの画面から戻ったりしても、自動では開き直さない）
  const shown = announce !== undefined && announce !== "loading";
  useEffect(() => {
    if (shown && endedAt) markAnnounced(endedAt, userId);
  }, [shown, endedAt, userId]);

  if (!enabled || !standing) return null;
  const { rank, prizes } = standing;
  if (rank === undefined && !prizes?.length) return null;
  if (announce !== undefined) {
    if (announce === "loading" || rank === undefined) return null;
    return (
      <AnnouncementDialog race={announce.race} rank={rank} prizes={prizes} onClose={() => setAnnounce(undefined)} />
    );
  }
  return (
    <section className="card home-standing-card">
      {rank !== undefined && (
        <p className="home-rank">
          <span className="muted small">{t("あなたの順位", "Your rank")}</span>
          <span className="home-rank-value">{lang === "en" ? ordinal(rank) : `${rank} 位`}</span>
        </p>
      )}
      {prizes && prizes.length > 0 && (
        <ul className="home-prizes">
          {prizes.map((p) => (
            <li key={p.prizeId}>
              <PrizeImage prize={p} />
              <span className="home-prize-name">{p.name}</span>
            </li>
          ))}
        </ul>
      )}
      {raceEnabled && rank !== undefined && (
        <button type="button" className="announce-replay" onClick={openAnnouncement}>
          {t("▶ 結果発表をもう一度見る", "▶ Watch the results again")}
        </button>
      )}
    </section>
  );
}
