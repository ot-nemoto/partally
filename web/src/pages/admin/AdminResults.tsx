import {
  type EventStateResponse,
  type PrizeDto,
  type PrizesResponse,
  prizePositions,
  prizesByPosition,
  type RankingResponse,
  type Settings,
  type SettingsResponse,
} from "@partally/shared";
import { useEffect, useState } from "react";
import { api, errorMessage } from "../../api";
import { Confetti } from "../../components/Confetti";
import { confirmDialog } from "../../components/ConfirmDialog";
import { PageTitle } from "../../components/PageTitle";
import { PrizeChips } from "../../components/PrizeChips";
import { RankingFromNote } from "../../components/RankingFrom";
import { RankingRace } from "../../components/RankingRace";
import { formatRecentTime } from "../../format";
import { rankingFromOf } from "../../hooks/useRanking";
import { pts, tr, useNames, useT } from "../../i18n";

/** 最後に発表する人数 */
const TOP = 5;

/** 視差効果を減らす設定の端末では、推移を再生せずに発表を出す（参加者のホームの発表と同じ） */
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/** 発表に使うもの。押したときに読み直す（画面を開いたまま、ほかで景品・開始時刻を直しても反映する） */
interface Announcement {
  /** 開始時刻からイベントを終了した時刻までのランキング（推移は終了した時刻で切る） */
  data: RankingResponse;
  /** 景品。開始時刻を指定している間（全期間の順位ではない）と、読めなかったときは無い */
  prizes?: PrizeDto[];
}

/**
 * 推移を、イベントを終了した時刻で切る（参加者のホームでの発表 /me/standing/race と同じ）。
 * 終了した後の出来事は推移に入っていないので、終了した時刻から押した時刻までの平らな所を再生しない。
 * 推移の最後の点（計算した時刻）と、終了した後に登録した人の始まりの点は、終了した時刻に寄せる
 */
export function clipAtEnd(data: RankingResponse, endedAt: string): RankingResponse {
  return {
    ...data,
    generatedAt: endedAt,
    ranking: data.ranking.map((e) => ({
      ...e,
      history: [...e.history.filter((h) => h.at < endedAt), { at: endedAt, points: e.points }],
    })),
  };
}

/** 押した後の進み具合。推移を再生している間と、1〜5 位の発表 */
type Stage = Announcement & { kind: "race" | "top" };

/**
 * 結果発表（#470）。会場のスクリーンに映して使う。終了する前は「イベントを終了する」だけを出し、
 * 押すと終了して、Ranking・Trend の開始時刻からイベントを終了した時刻までの順位の推移を再生し（#475）、
 * 続けて 1〜5 位（景品と同じく、紐づけを解除した人と幹事を除いて数える）を、1 位は紙吹雪と一緒に発表する。
 * 終了した後に開いたときは、発表のやり直しと、終了の取り消しを出す
 */
export function AdminResults() {
  const t = useT();
  const [endedAt, setEndedAt] = useState<string | null>();
  const [stage, setStage] = useState<Stage>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    api<EventStateResponse>("GET", "/admin/event")
      .then((res) => setEndedAt(res.endedAt ?? null))
      .catch((e) => setError(errorMessage(e)));
  }, []);

  /**
   * Ranking・Trend と同じ開始時刻（設定の rankingFromTime。#400）からのランキングを読み、イベントを終了した時刻で切って、
   * 推移の再生から始める（#475。いつ押しても、終了した時刻で止まる）。景品は全期間の順位で渡すので、
   * 開始時刻を指定している間は添えない（Ranking と同じ）。景品は読めなくても発表する。
   * 設定は、終了するときに読んだもの（saved）があれば使い回す（読み直しの失敗で、終了の直後の発表が止まらないように）
   */
  async function play(end: string, saved?: SettingsResponse["settings"]) {
    const settings = saved ?? (await api<SettingsResponse>("GET", "/admin/settings")).settings;
    const from = rankingFromOf(settings.rankingFromTime, settings.scheduleDate);
    const [ranking, prizes] = await Promise.all([
      api<RankingResponse>("GET", from ? `/admin/ranking?from=${encodeURIComponent(from)}` : "/admin/ranking"),
      from
        ? undefined
        : api<PrizesResponse>("GET", "/admin/prizes").then(
            (res) => res.prizes,
            () => undefined,
          ),
    ]);
    window.scrollTo({ top: 0 });
    setStage({ kind: reducedMotion() ? "top" : "race", data: clipAtEnd(ranking, end), prizes });
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
      // ほかの幹事が先に終了・取り消しをしたときなど、断られたら今の状態を読み直してボタンを合わせる
      await api<EventStateResponse>("GET", "/admin/event").then(
        (res) => setEndedAt(res.endedAt ?? null),
        () => undefined,
      );
    } finally {
      setBusy(false);
    }
  }

  /** 終了する（確認の前に、ホームでの発表の設定を読み直す間も、ボタンを押せなくして二重に始めない） */
  function end() {
    return run(async () => {
      // 確認に、ホームでの発表（保存済みの設定）がどうなるかを出す。読めなくても終了はできる
      const saved = await api<SettingsResponse>("GET", "/admin/settings").then(
        (res) => res.settings,
        () => undefined,
      );
      const question = tr(
        `イベントを終了します。今より後の写真・お気に入り・ゲームはポイントに数えません（受付は続きます）。確認待ちの写真でポイントに入れたいものは、先に承認してください。終了すると、順位の推移の再生に続けて 1〜${TOP} 位を発表します。\n\n${announcementNote(saved, true)}\n\nよろしいですか？`,
        `End the event? Photos, favorites and games after now won’t count toward points (they’re still accepted). Approve any pending photos you want counted first. After ending, the ranking replays and then the top ${TOP} are announced.\n\n${announcementNote(saved, false)}`,
      );
      if (!(await confirmDialog(question))) return;
      const res = await api<EventStateResponse>("POST", "/admin/event/end");
      setEndedAt(res.endedAt ?? null);
      if (res.endedAt) await play(res.endedAt, saved);
    });
  }

  async function reopen() {
    const question = tr(
      "イベントの終了を取り消します。終了した後の写真・お気に入り・ゲームもポイントに数えます。よろしいですか？",
      "Undo ending the event? Photos, favorites and games after it ended will count toward points again.",
    );
    if (!(await confirmDialog(question))) return;
    await run(async () => {
      const res = await api<EventStateResponse>("POST", "/admin/event/reopen");
      setEndedAt(res.endedAt ?? null);
      setStage(undefined);
    });
  }

  if (stage?.kind === "race") {
    return (
      <section className="results">
        <PageTitle en="Result" ja="結果発表">
          <div className="title-actions">
            <button type="button" onClick={() => setStage({ ...stage, kind: "top" })}>
              {t("スキップ", "Skip")}
            </button>
          </div>
        </PageTitle>
        <RankingFromNote from={stage.data.from} prizes />
        <RankingRace data={stage.data} onDone={() => setStage({ ...stage, kind: "top" })} />
      </section>
    );
  }

  return (
    <section className="results">
      <PageTitle en="Result" ja="結果発表">
        {endedAt && (
          <div className="title-actions">
            <button type="button" onClick={() => run(() => play(endedAt))} disabled={busy}>
              {stage ? t("▶ もう一度再生", "▶ Replay") : t("▶ 推移を再生して発表", "▶ Replay and announce")}
            </button>
          </div>
        )}
      </PageTitle>
      {error && <p className="error">{error}</p>}
      {endedAt === undefined && !error && <p className="muted">{t("読み込み中…", "Loading…")}</p>}
      {endedAt === null && (
        <div className="results-start">
          <button type="button" className="danger results-end" onClick={end} disabled={busy}>
            {t("イベントを終了する", "End the event")}
          </button>
          <p className="muted small">
            {t(
              `押した時刻より後の写真の公開・お気に入り・ゲームの終了は、ポイントに数えません（ランキング・推移・景品の順位も止まります）。写真のアップロードやお気に入り、ゲームの回答の受付は続きます。参加者の画面には「イベントは終了しました」と出ます。開催中のゲーム（ラウンドを含む）があるときは、先に終了するか下書きに戻してください。終了すると、順位の推移を再生してから 1〜${TOP} 位を発表します。`,
              `Photos published, favorites chosen and games ended after you press this don’t count toward points (the ranking, trend and prize positions stop too). Uploads, favorites and game answers are still accepted. Participants see “The event has ended”. If a game (or round) is running, end it or return it to draft first. After ending, the ranking replays and then the top ${TOP} are announced.`,
            )}
          </p>
        </div>
      )}
      {stage?.kind === "top" && (
        <>
          <RankingFromNote from={stage.data.from} prizes />
          <TopRanks data={stage.data} prizes={stage.prizes} />
        </>
      )}
      {endedAt && (
        <div className="results-ended">
          <p className="muted small">
            {t(`${formatRecentTime(endedAt)} に終了しました。`, `Ended at ${formatRecentTime(endedAt)}.`)}
            {t(
              "取り消すと、終了した後の写真・お気に入り・ゲームもポイントに数えます。",
              " Undoing counts photos, favorites and games after that again.",
            )}
          </p>
          <button type="button" onClick={reopen} disabled={busy}>
            {t("終了を取り消す", "Undo end")}
          </button>
        </div>
      )}
    </section>
  );
}

/** 1〜5 位の発表。順位は景品と同じ数え方（上から何番目の人か。紐づけを解除した人と幹事は数えない） */
function TopRanks({ data, prizes }: Announcement) {
  const t = useT();
  const tn = useNames();
  const [confetti, setConfetti] = useState(false);
  const positions = prizePositions(data.ranking);
  const byPosition = prizesByPosition(prizes ?? []);
  const top = data.ranking
    .flatMap((entry) => {
      const position = positions.get(entry.userId);
      return position !== undefined && position <= TOP ? [{ entry, position }] : [];
    })
    .sort((a, b) => a.position - b.position);
  // 1 位の行が出るのに合わせて、クラッカーの紙吹雪を出す（#475。視差効果を減らす設定では Confetti が何も描かない）
  const firstDelay = delayOf(1, top.length);
  useEffect(() => {
    if (top.length === 0) return;
    const timer = setTimeout(() => setConfetti(true), firstDelay * 1000);
    return () => clearTimeout(timer);
  }, [firstDelay, top.length]);
  if (top.length === 0) return <p className="muted">{t("まだ参加者がいません。", "No participants yet.")}</p>;
  return (
    <>
      {confetti && <Confetti />}
      <ol className="results-top" aria-label={t(`1〜${TOP} 位`, `Top ${TOP}`)}>
        {top.map(({ entry, position }) => {
          const rowPrizes = byPosition.get(position);
          const delay = delayOf(position, top.length);
          return (
            <li
              key={entry.userId}
              className={`card results-top-row results-top-${position}`}
              style={{ animationDelay: `${delay}s` }}
            >
              <span className="results-top-rank">{t(`${position} 位`, `#${position}`)}</span>
              <span className="results-top-name">
                {tn.name(entry.displayName)}
                {rowPrizes && <PrizeChips prizes={rowPrizes} />}
              </span>
              <strong className="results-top-points">{t(`${entry.points} pt`, pts(entry.points))}</strong>
            </li>
          );
        })}
      </ol>
    </>
  );
}

/** 行を出すまでの秒数。下の順位から 0.6 秒ずつ出し、1 位は少し間をおいて最後に出す（5 人に満たなくても、最初の行はすぐ出る） */
function delayOf(position: number, count: number): number {
  return (count - position) * 0.6 + (position === 1 && count > 1 ? 0.2 : 0);
}

/** 終了の確認に添える、参加者のホームでの発表（保存済みの設定で決まる） */
function announcementNote(saved: Settings | undefined, ja: boolean) {
  if (!saved) {
    return ja
      ? "「ホーム画面での発表」がオンなら、10〜15 秒ほどで参加者のホームに順位・景品が出ます。"
      : "If announcing on the home screen is on, ranks and prizes appear on participants’ home screens within 10–15 seconds.";
  }
  const { homeRankVisible: rank, homePrizeVisible: prize } = saved;
  return ja
    ? rank || prize
      ? `終了すると、10〜15 秒ほどで参加者のホームに自分の${rank && prize ? "順位と景品" : rank ? "順位" : "順位の景品（景品のある順位の人だけ）"}が出ます。`
      : "参加者のホームに、順位・景品は出ません（Setting の「ホーム画面での発表」がオフです）。"
    : rank || prize
      ? `Within 10–15 seconds, each participant’s ${rank && prize ? "rank and prize" : rank ? "rank" : "prize for their rank (if there is one)"} will appear on their home screen.`
      : "Ranks and prizes won’t appear on participants’ home screens (announcing is off in Setting).";
}
