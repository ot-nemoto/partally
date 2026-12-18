import type { GameArchiveItem } from "@partally/shared/game-archive";
import type { ScheduleFileRoundItem } from "@partally/shared/schedule-file";
import { describe, expect, it } from "vitest";
import { fileRounds, planRoundItems } from "./scheduleRounds";

const game = (name: string, round?: GameArchiveItem["round"]): GameArchiveItem => ({
  format: "quiz",
  name,
  description: "",
  choices: [],
  slots: [],
  ranks: [],
  voterPoints: 0,
  majorityPoints: 0,
  minorityPoints: 0,
  responderPoints: 0,
  audiencePoints: 0,
  ...(round ? { round } : {}),
});
const item = (name: string, position: number, startMinute: number, durationMinutes = 30): ScheduleFileRoundItem => ({
  startMinute,
  durationMinutes,
  detail: "",
  round: { name, position },
});

describe("ファイルのゲームが入っていたラウンド", () => {
  it("名前と並びが同じものを 1 つにまとめ、ラウンドの並びの順・中の順にする。ラウンドに入っていないゲームは除く", () => {
    const rounds = fileRounds([
      game("B2", { name: "後半", position: 1, index: 1, mode: "sequential", timeLimitSeconds: 180, revealSeconds: 10 }),
      game("単独"),
      game("B1", { name: "後半", position: 1, index: 0, mode: "sequential", timeLimitSeconds: 180, revealSeconds: 10 }),
      game("A1", { name: "前半", position: 0, index: 0 }),
    ]);
    expect(rounds).toEqual([
      { name: "前半", position: 0, games: [3] },
      { name: "後半", position: 1, mode: "sequential", timeLimitSeconds: 180, revealSeconds: 10, games: [2, 0] },
    ]);
  });
});

describe("ラウンドの項目のつなぎ方（#418）", () => {
  it("一緒に取り込むゲームのラウンドには、同じ名前が 2 つあっても、元と同じ並びのものにつなぐ", () => {
    const targets = [
      { name: "クイズ", position: 0, roundId: "R1" },
      { name: "クイズ", position: 2, roundId: "R2" },
    ];
    const plan = planRoundItems([item("クイズ", 2, 600), item("クイズ", 0, 660)], targets, []);
    expect(plan.map((p) => p.target?.roundId)).toEqual(["R2", "R1"]);
    // 名前が同じでも、並びが違うラウンド（ゲームが入っていなくて書き出されなかった）には、つながない
    expect(planRoundItems([item("クイズ", 1, 600)], targets, [])[0]).toMatchObject({ problem: "noRound" });
  });

  it("今あるラウンドには、名前だけでつなぐ（同じ名前なら並びの先のもの）。無ければ取り込まない", () => {
    const plan = planRoundItems(
      [item("クイズ", 5, 600), item("ビンゴ", 0, 660)],
      [
        { name: "クイズ", roundId: "R1" },
        { name: "クイズ", roundId: "R2" },
      ],
      [],
    );
    expect(plan.map((p) => [p.target?.roundId, p.problem])).toEqual([
      ["R1", undefined],
      [undefined, "noRound"],
    ]);
  });

  it("残る項目と時間が重なるものは取り込まない。終わりと始まりが同じなら重ならない。取り込まない項目は、ほかの項目の重なりに数えない", () => {
    const targets = [{ name: "クイズ", roundId: "R1" }];
    const plan = planRoundItems(
      [
        item("クイズ", 0, 570),
        item("クイズ", 0, 615),
        item("クイズ", 0, 630),
        item("無い", 0, 700),
        item("クイズ", 0, 710),
      ],
      targets,
      [{ startMinute: 600, durationMinutes: 30 }],
    );
    expect(plan.map((p) => p.problem)).toEqual([undefined, "overlap", undefined, "noRound", undefined]);
    // ファイルの中で重なっているものは、先のものだけを取り込む
    expect(planRoundItems([item("クイズ", 0, 600), item("クイズ", 0, 610)], targets, []).map((p) => p.problem)).toEqual(
      [undefined, "overlap"],
    );
  });
});
