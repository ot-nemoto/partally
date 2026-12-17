import type { RankingResponse } from "@partally/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNames, useT } from "../i18n";
import { formatTime, needsDate, valueAt } from "../rankingHistory";

/** 最初に点が入る少し前から今までを再生する時間 */
const RACE_MS = 20_000;
/** 1 行の高さ（px）。並び替えは行の高さぶん縦に動かして見せる */
const ROW_HEIGHT = 44;

/**
 * 順位の推移を再生するバーチャートレース。時刻を進めながら、その時点で登録済みの全員を横棒で並べる。
 * 抜いた・抜かれたで行が上下に動き、最後は今のランキングと同じ並びで止まる。
 * 管理画面では「停止」「もう一度」「表に戻る」を出す。参加者のホームでの発表（#460）では、ボタンは呼ぶ側が出し、
 * me の行を目立たせて、スクロールできる枠（.race-scroll）の中で自分の行を追う。終わると onDone を呼ぶ
 */
export function RankingRace({
  data,
  onClose,
  me,
  hidePoints = false,
  still = false,
  onDone,
}: {
  data: RankingResponse;
  /** 管理画面のボタン（停止・表に戻る）。無ければボタンを出さない */
  onClose?: () => void;
  /** 目立たせる自分の userId */
  me?: string;
  /** ポイントの数字を出さない（棒の長さだけを見せる） */
  hidePoints?: boolean;
  /** 動かさずに、最後の並びだけを出す（視差効果を減らす設定の端末。#460） */
  still?: boolean;
  onDone?: () => void;
}) {
  const t = useT();
  const tn = useNames();
  const endTime = Date.parse(data.generatedAt);
  // 時刻は毎フレーム読み直さないよう、先に数にしておく
  const entries = useMemo(
    () =>
      data.ranking.map((entry) => ({
        entry,
        history: entry.history.map((h) => ({ at: Date.parse(h.at), points: h.points })),
      })),
    [data],
  );
  // 始まりは最初に点が入った時刻の少し前にする（前日に登録した人がいても、点の動かない時間を長く再生しない）。
  // まだ誰にも点がなければ最初の登録から
  const startTime = useMemo(() => {
    let firstScore = endTime;
    let firstJoin = endTime;
    for (const { history } of entries) {
      firstJoin = Math.min(firstJoin, history[0]?.at ?? endTime);
      firstScore = Math.min(firstScore, history.find((h) => h.points !== 0)?.at ?? endTime);
    }
    if (firstScore >= endTime) return firstJoin;
    return Math.max(firstJoin, firstScore - Math.max(60_000, (endTime - firstScore) * 0.05));
  }, [entries, endTime]);
  const withDate = needsDate(endTime - startTime);

  const [time, setTime] = useState(still ? endTime : startTime);
  /** 「もう一度」で増やして再生し直す */
  const [round, setRound] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: round は再生し直すためだけに見る
  useEffect(() => {
    if (still) return;
    let frame = 0;
    const begin = performance.now();
    const tick = (now: number) => {
      const progress = Math.min((now - begin) / RACE_MS, 1);
      setTime(startTime + (endTime - startTime) * progress);
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [round, startTime, endTime, still]);
  const done = time >= endTime;
  // 終わったことを 1 回だけ知らせる（呼ぶ側の関数が描くたびに変わっても、知らせ直さない）
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  useEffect(() => {
    if (done) onDoneRef.current?.();
  }, [done]);

  // その時点のポイントの高い順。同点は今のランキングの並び（同じポイントのときの優先順を反映済み）で上下を決める。
  // 途中の時点の項目ごとのポイントは分からないので、再生中は同点を同じ順位にし、最後は今のランキングの順位
  // （優先順で必ず分けた順位）にそろえる。登録前の人は出さない
  const standings = entries
    .map(({ entry, history }, order) => ({ entry, order, points: valueAt(history, time) }))
    .filter((s): s is typeof s & { points: number } => s.points !== undefined)
    .sort((a, b) => b.points - a.points || a.order - b.order);
  const positions = new Map<string, { index: number; rank: number; points: number }>();
  standings.forEach((s, index) => {
    const prev = standings[index - 1];
    const tied = prev && prev.points === s.points && (!done || prev.entry.rank === s.entry.rank);
    const rank = tied ? (positions.get(prev.entry.userId)?.rank ?? index + 1) : index + 1;
    positions.set(s.entry.userId, { index, rank, points: s.points });
  });
  // 棒の長さはその時点の 1 位を 100% にする
  const max = Math.max(1, standings[0]?.points ?? 0);
  const progress = endTime > startTime ? (time - startTime) / (endTime - startTime) : 1;

  // 下までスクロールした所で押しても、表や再生の始まりが見えるよう画面の上へ戻す
  function replay() {
    window.scrollTo({ top: 0 });
    setRound((r) => r + 1);
  }
  function close() {
    window.scrollTo({ top: 0 });
    onClose?.();
  }

  // 自分の行が、スクロールできる枠の真ん中あたりに見えるように追う（行が動くたびに）
  const boardRef = useRef<HTMLDivElement>(null);
  const myIndex = me === undefined ? undefined : positions.get(me)?.index;
  useEffect(() => {
    const board = boardRef.current;
    const box = board?.closest<HTMLElement>(".race-scroll");
    if (!board || !box || myIndex === undefined) return;
    // 枠の中での行の位置。上に貼り付く時刻の帯の下の、残りの高さの真ん中に来るようにする
    const sticky = box.querySelector<HTMLElement>(".race-sticky")?.offsetHeight ?? 0;
    const rowTop =
      board.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop + myIndex * ROW_HEIGHT;
    const top = rowTop - sticky - (box.clientHeight - sticky - ROW_HEIGHT) / 2;
    box.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }, [myIndex]);

  return (
    <div className="race card">
      {/* 全員を並べると長くなるので、時刻とボタンはスクロールしても画面の上に残す */}
      <div className="race-sticky">
        <div className="race-head">
          <span className="race-time">{formatTime(time, withDate)}</span>
          {onClose && (
            <div className="race-actions">
              {done ? (
                <>
                  <button type="button" className="primary" onClick={replay}>
                    {t("もう一度", "Replay")}
                  </button>
                  <button type="button" onClick={close}>
                    {t("表に戻る", "Back to table")}
                  </button>
                </>
              ) : (
                <button type="button" onClick={close}>
                  {t("停止", "Stop")}
                </button>
              )}
            </div>
          )}
        </div>
        <div className="race-progress" aria-hidden="true">
          <div style={{ width: `${progress * 100}%` }} />
        </div>
      </div>
      {/*
        行は常に同じ順で描き、位置だけを変えて動かす（並べ替えると動きが付かない）。
        読み上げでは見た目と順番が合わないので、全体を 1 枚の絵として扱う
      */}
      <div
        ref={boardRef}
        className={`race-board${hidePoints ? " no-points" : ""}`}
        style={{ height: Math.max(standings.length, 1) * ROW_HEIGHT }}
        role="img"
        aria-label={t(
          "順位の推移のアニメーション。終わると今のランキングと同じ並びになります",
          "Animation of the ranking over time. It ends in the current ranking order.",
        )}
      >
        {data.ranking.map((entry) => {
          const pos = positions.get(entry.userId);
          // 登録前の人は最後の行のすぐ下に隠しておき、登録したら下から現れる
          const shown = pos !== undefined;
          // 紐づけを解除した人と、ランキング・景品の対象外の人（#397）は薄くし、表彰台の色も付けない
          const dimmed = entry.status === "unbound" || entry.excluded === true;
          const mine = entry.userId === me;
          return (
            <div
              key={entry.userId}
              className={`race-row${dimmed ? " dimmed" : ""}${mine ? " me" : ""}`}
              style={{
                transform: `translateY(${(pos?.index ?? standings.length) * ROW_HEIGHT}px)`,
                opacity: shown ? 1 : 0,
                height: ROW_HEIGHT,
              }}
            >
              <span className={`race-rank${pos && pos.rank <= 3 && !dimmed ? " podium" : ""}`}>{pos?.rank}</span>
              <span className="race-name" title={tn.name(entry.displayName)}>
                {/* 自分の行は、称号の代わりに「あなた」と出す（名前が長くても切れない所に置く） */}
                {mine ? (
                  <span className="race-epithet race-you">{t("あなた", "You")}</span>
                ) : (
                  <span className="race-epithet">〈{tn.epithet(entry.epithet)}〉</span>
                )}
                <span className="race-person">{entry.name}</span>
              </span>
              <span className="race-track">
                {(pos?.points ?? 0) > 0 && (
                  <span className="race-bar" style={{ width: `${((pos?.points ?? 0) / max) * 100}%` }} />
                )}
              </span>
              {!hidePoints && <strong className="race-points">{pos?.points ?? 0}</strong>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
