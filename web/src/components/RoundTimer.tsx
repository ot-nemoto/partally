import { useEffect, useRef, useState } from "react";
import { formatRecentTime } from "../format";
import { useT } from "../i18n";

/** 残り時間を数え直す間 */
const TICK_MS = 1_000;
/**
 * 時間になった後も終わったことが分からないとき（端末の時計のずれ・自動で終了できない問題があるなど）に、
 * もう一度読み直すまでの間。呼び直すたびに倍にし（1 秒・2 秒・4 秒…）、1 分までにする。
 * 時計が少し進んでいる端末では最初の読み直しが早すぎるので、次の問題の時間が減らないよう短い間から始める（#448）
 */
const RETRY_FIRST_MS = 1_000;
const RETRY_MAX_MS = 60_000;
/** 読み直しの応答が返らないとき、待つのをやめるまでの時間 */
const CALL_WAIT_MAX_MS = 10_000;

/**
 * 呼び出しを、間を空けながら繰り返す。間は、前の呼び出しが終わってから数える。参加者の画面は、新しい読み直しを始めると
 * 前の応答を捨てるので、応答を待たずに呼び直すと、応答が遅いときほど次の問題が出るのが遅れる（#448）。戻り値で止める
 */
export function repeatWithBackoff(call: () => unknown): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = async (delay: number) => {
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      giveUp = setTimeout(resolve, CALL_WAIT_MAX_MS);
    });
    try {
      await Promise.race([call(), waited]);
    } catch {
      // 失敗しても、次の呼び出しに任せる
    } finally {
      clearTimeout(giveUp);
    }
    if (!stopped) timer = setTimeout(() => void run(Math.min(delay * 2, RETRY_MAX_MS)), delay);
  };
  void run(RETRY_FIRST_MS);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** 終了の時刻までの残り（ミリ秒。過ぎていれば 0）。1 秒ごとに数え直す */
export function useRemainingMs(endsAt: string | undefined): number | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!endsAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [endsAt]);
  return endsAt ? Math.max(0, Date.parse(endsAt) - now) : undefined;
}

/** 「12:05」「1:02:05」の形（切り上げた秒で） */
export function formatRemaining(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/**
 * 終了の時刻までの残り（ミリ秒）を返し、時間になったら onTimeUp を呼ぶ（サーバが終了する）。終わったことが分かるまで
 * （endsAt が変わるか無くなるまで）、間を空けながら呼び直す
 */
export function useTimeUpRetry(endsAt: string | undefined, onTimeUp: () => unknown): number | undefined {
  const remaining = useRemainingMs(endsAt);
  const timeUp = remaining === 0;
  const callback = useRef(onTimeUp);
  callback.current = onTimeUp;
  useEffect(() => {
    if (!timeUp) return;
    return repeatWithBackoff(() => callback.current());
  }, [timeUp]);
  return remaining;
}

/**
 * ラウンドの残り時間（#380）。1 問ずつ出すラウンドでは、今の問題の残り時間（#421）。時間になったら onTimeUp を呼び
 * （サーバが終了する・次の問題に切り替える）、終わったことが分かるまで間を空けながら呼び直す。終わると、呼び出し側がこの部品を外す
 */
export function RoundTimer(props: {
  endsAt: string;
  /** 読み直しが終わるまでを Promise で返す（終わってから次の間を数える） */
  onTimeUp: () => Promise<void>;
  className?: string;
  /** 時間になると、終了ではなく次の問題に切り替わる（幹事の画面で出す。#421） */
  toNext?: boolean;
  /** 答えを出している間の、次の問題までの残り時間（#482） */
  reveal?: boolean;
}) {
  const t = useT();
  const remaining = useTimeUpRetry(props.endsAt, props.onTimeUp) ?? 0;
  const timeUp = remaining === 0;
  const end = formatRecentTime(props.endsAt);
  return (
    <p className={`round-timer${timeUp ? " round-timer-up" : ""} ${props.className ?? ""}`} role="timer">
      {timeUp ? (
        props.reveal ? (
          t("まもなく次の問題です", "Next question coming up")
        ) : (
          t("時間になりました", "Time’s up")
        )
      ) : props.reveal ? (
        <>
          {t("次の問題まで ", "Next question in ")}
          <strong className="round-timer-left">{formatRemaining(remaining)}</strong>
          {t(`（${end} に出ます）`, ` (at ${end})`)}
        </>
      ) : (
        <>
          {t("残り ", "")}
          <strong className="round-timer-left">{formatRemaining(remaining)}</strong>
          {props.toNext
            ? t(`（${end} に次の問題へ）`, ` left (next question at ${end})`)
            : t(`（${end} に終了）`, ` left (ends at ${end})`)}
        </>
      )}
    </p>
  );
}
