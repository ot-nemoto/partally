import type { GameResultDto } from "@partally/shared";
import { people, useT } from "../i18n";

/** 分布の棒の数の上限（これより幅が広いときは、同じ幅の区間にまとめる） */
const MAX_BINS = 20;

export interface NumberBins {
  /** 区間の左端（いちばん小さい数） */
  lo: number;
  /** 区間の右端（いちばん大きい数） */
  hi: number;
  /** 区間ごとの人数（左から） */
  counts: number[];
  /** 数が入る区間の番号 */
  binOf: (value: number) => number;
  /** 数が入る棒の真ん中の位置（左端 0・右端 1）。正解の線に使う（区間にまとめても、線が棒と棒の間に来ないように） */
  positionOf: (value: number) => number;
}

/**
 * 数値予想の答えを、横に並べる区間に分ける（#469）。範囲は答えと正解の両方が入るようにする。
 * 整数だけで幅が MAX_BINS 以下なら 1 つの数に 1 本、それより広ければ MAX_BINS 本の同じ幅の区間にまとめる
 */
export function numberBins(values: readonly number[], correct?: number): NumberBins {
  const all = correct === undefined ? [...values] : [...values, correct];
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const integers = all.every(Number.isInteger);
  const perValue = integers && hi - lo + 1 <= MAX_BINS;
  const n = perValue ? hi - lo + 1 : hi === lo ? 1 : MAX_BINS;
  const binOf = (v: number) => (perValue ? v - lo : Math.min(n - 1, Math.floor(((v - lo) / (hi - lo || 1)) * n)));
  const positionOf = (v: number) => (binOf(v) + 0.5) / n;
  const counts = Array.from({ length: n }, () => 0);
  for (const v of values) counts[binOf(v)]! += 1;
  return { lo, hi, counts, binOf, positionOf };
}

/** 数値予想の全員の答えの分布。正解の位置に線を引き、自分の答えの棒を色で示す（名前は出さない） */
export function NumberDistribution({ game: g }: { game: GameResultDto }) {
  const t = useT();
  const values = g.numberValues ?? [];
  if (values.length === 0) return null;
  const correct = g.correct === undefined ? undefined : Number(g.correct);
  const mine = g.answered && g.myAnswer !== undefined ? Number(g.myAnswer) : undefined;
  const bins = numberBins(values, Number.isFinite(correct) ? correct : undefined);
  const most = Math.max(...bins.counts);
  const myBin = mine === undefined ? undefined : bins.binOf(mine);
  const summary = t(
    `${values.length} 人の答え（${bins.lo}〜${bins.hi}）`,
    `${people(values.length)} answered (${bins.lo}–${bins.hi})`,
  );
  return (
    <figure className="result-chart number-distribution">
      <figcaption className="small muted">{summary}</figcaption>
      <div className="number-distribution-plot" role="img" aria-label={summary}>
        {bins.counts.map((count, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: 区間は左からの番号で決まり、並びは変わらない
            key={i}
            className={`number-distribution-bin${i === myBin ? " mine" : ""}`}
            style={{ height: count === 0 ? 0 : `${Math.max(6, (count / most) * 100)}%` }}
          />
        ))}
        {correct !== undefined && Number.isFinite(correct) && (
          // 正解の数が入る棒の真ん中に線を引く
          <span className="number-distribution-correct" style={{ left: `${bins.positionOf(correct) * 100}%` }} />
        )}
      </div>
      <div className="number-distribution-axis small muted">
        <span>{bins.lo}</span>
        <span>{bins.hi}</span>
      </div>
      <p className="number-distribution-legend small">
        {correct !== undefined && (
          <span className="legend-correct">{t(`正解 ${g.correct}`, `Answer: ${g.correct}`)}</span>
        )}
        {mine !== undefined && <span className="legend-mine">{t(`あなた ${mine}`, `You: ${mine}`)}</span>}
      </p>
    </figure>
  );
}

/** 多数決の選択肢ごとの人数。自分が選んだ選択肢を色と「あなた」で示す（名前は出さない） */
export function MajorityCounts({ game: g }: { game: Pick<GameResultDto, "choiceCounts"> }) {
  const t = useT();
  const rows = g.choiceCounts ?? [];
  if (rows.length === 0) return null;
  const most = Math.max(1, ...rows.map((r) => r.count));
  return (
    <ul className="result-chart majority-counts">
      {rows.map((r, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 選択肢は同じ文字のことがあり、並びは選択肢の順で変わらない
        <li key={i} className={r.mine ? "mine" : undefined}>
          <span className="majority-counts-text">
            {r.text}
            {r.mine && <span className="majority-counts-you small">{t("あなた", "You")}</span>}
          </span>
          <span className="majority-counts-bar">
            <span style={{ width: `${(r.count / most) * 100}%` }} />
          </span>
          <span className="majority-counts-count small">{t(`${r.count} 人`, people(r.count))}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * 正解・不正解のスタンプ（#469）。クイズは自分の正誤、合言葉は正解できたか、代表チャレンジは回答者の判定。
 * ほかの形式は出さない（undefined）
 */
export function resultStamp(g: GameResultDto): boolean | undefined {
  if (g.format === "quiz") return g.myCorrect;
  if (g.format === "keyword") return g.answered;
  if (g.format === "challenge") return g.responder?.correct;
  return undefined;
}
