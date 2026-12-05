import { type RefObject, useEffect, useLayoutEffect, useState } from "react";

/** 時間軸を見る場所に入れる時間（分）。開いたときに 3 時間分が見える */
export const SCHEDULE_VIEW_MINUTES = 180;
/**
 * 1 分の高さの下限（px）。5 分の項目が 20px になり、タイトル（0.75rem）が 1 行で入る。
 * 画面が低くて 3 時間分を入れると下回るときは、文字が読めることを優先して、入る時間を短くする
 */
export const MIN_PX_PER_MINUTE = 4;

/** 時間軸を見る場所の高さ（px）から、1 分の高さ（px）を決める */
export function schedulePxPerMinute(viewHeight: number): number {
  return Math.max(MIN_PX_PER_MINUTE, viewHeight / SCHEDULE_VIEW_MINUTES);
}

/** 画面に固定して出る行（参加者の画面の下のタブ、管理画面の上のヘッダーとタイトルの行）。時間軸を見る場所から除く */
const FIXED_BARS = ".tabbar, .admin-header, .title-bar";

/**
 * スケジュールの時間軸の 1 分の高さ（px）。時間軸を見る場所に 3 時間分が入る大きさにする（下限あり）。
 * 見る場所は、viewport を渡せばその枠（管理画面のプレビューのスマホの枠）、渡さなければ画面から固定の行を除いた所。
 * 画面の幅（向きを変えたときなど）、固定の行、枠の大きさが変わったら計算し直す。
 * 測る前（最初の描画、枠がまだ見えていない間）は undefined
 */
export function useScheduleScale(viewport?: RefObject<HTMLElement | null>): number | undefined {
  const [scale, setScale] = useState<number>();
  // 画面で測るときは、描く前（useLayoutEffect）に測る。枠で測るときは、親の枠の ref が付いてから（useEffect）測る
  // （子の useLayoutEffect は、親の ref が付く前に動く）
  useLayoutEffect(() => {
    if (viewport) return;
    // 固定の行は、文字の読み込み・言語の切り替え・折り返しで高さが変わるので、大きさが変わるたびにも測り直す
    const bars = [...document.querySelectorAll<HTMLElement>(FIXED_BARS)];
    return watchScale(() => window.innerHeight - fixedBarsHeight(), setScale, bars);
  }, [viewport]);
  useEffect(() => {
    if (!viewport) return;
    // 枠は、ダイアログが開くまで高さが 0 なので、枠の大きさが変わるたびにも測り直す
    const frame = viewport.current;
    return watchScale(() => frame?.clientHeight ?? 0, setScale, frame ? [frame] : []);
  }, [viewport]);
  return scale;
}

/** 固定して出る行の高さの合計（px） */
function fixedBarsHeight(): number {
  let height = 0;
  for (const bar of document.querySelectorAll<HTMLElement>(FIXED_BARS)) height += bar.getBoundingClientRect().height;
  return height;
}

/**
 * 見る場所の高さから縮尺を決め、画面の幅、または observed の要素の大きさが変わるたびに決め直す。
 * 画面の高さだけが変わったとき（スマホでスクロールしてアドレスバーが出入りしたとき、キーボードが出たとき）は
 * 決め直さない（スクロールの途中で時間軸の大きさが変わらないように）。
 * 高さが 0 以下（まだ見えていない）のときは決めない。戻り値で見張るのをやめる
 */
function watchScale(viewHeight: () => number, setScale: (scale: number) => void, observed: Element[]): () => void {
  const measure = () => {
    const height = viewHeight();
    if (height > 0) setScale(schedulePxPerMinute(height));
  };
  let width = window.innerWidth;
  const onResize = () => {
    if (window.innerWidth === width) return;
    width = window.innerWidth;
    measure();
  };
  measure();
  window.addEventListener("resize", onResize);
  const observer = new ResizeObserver(measure);
  for (const el of observed) observer.observe(el);
  return () => {
    window.removeEventListener("resize", onResize);
    observer.disconnect();
  };
}
