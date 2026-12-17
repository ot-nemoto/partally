import { describe, expect, it } from "vitest";
import {
  displayNameInEnglish,
  EPITHET_PREFIXES,
  EPITHET_PREFIXES_EN,
  EPITHET_TITLES,
  EPITHET_TITLES_EN,
  epithetInEnglish,
  formatDisplayName,
  nameSchema,
  randomEpithet,
  updateUserRequestSchema,
} from "./index.js";

describe("nameSchema", () => {
  it("全角英数・前後空白・連続空白を正規化する", () => {
    expect(nameSchema.parse("  ＴＡＮＡＫＡ　　太郎 ")).toBe("TANAKA 太郎");
  });

  it("空文字と 21 文字以上を拒否する", () => {
    expect(nameSchema.safeParse("　 ").success).toBe(false);
    expect(nameSchema.safeParse("あ".repeat(21)).success).toBe(false);
    expect(nameSchema.safeParse("あ".repeat(20)).success).toBe(true);
  });
});

describe("randomEpithet", () => {
  it("形容と称号を組み合わせる", () => {
    expect(randomEpithet(() => 0)).toBe(`${EPITHET_PREFIXES[0]}${EPITHET_TITLES[0]}`);
  });

  it("80 名分を賄える組み合わせ数がある", () => {
    const all = new Set(EPITHET_PREFIXES.flatMap((p) => EPITHET_TITLES.map((t) => p + t)));
    expect(all.size).toBeGreaterThanOrEqual(2000);
  });

  it("すべての組み合わせが二つ名の上限文字数に収まる", () => {
    const longest =
      Math.max(...EPITHET_PREFIXES.map((p) => p.length)) + Math.max(...EPITHET_TITLES.map((t) => t.length));
    expect(longest).toBeLessThanOrEqual(20);
  });
});

describe("formatDisplayName", () => {
  it("〈二つ名〉名前 の形式にする", () => {
    expect(formatDisplayName("疾風の魔術師", "田中")).toBe("〈疾風の魔術師〉田中");
  });
});

describe("二つ名の英語（#465）", () => {
  it("前半・後半のすべての語に、空でない重ならない英訳がある", () => {
    for (const [words, en] of [
      [EPITHET_PREFIXES, EPITHET_PREFIXES_EN],
      [EPITHET_TITLES, EPITHET_TITLES_EN],
    ] as const) {
      const translated = words.map((w) => (en as Record<string, string>)[w]);
      expect(translated.every((t) => !!t?.trim())).toBe(true);
      expect(new Set(translated).size).toBe(words.length);
    }
  });

  it("抽選のどの組み合わせも「前半 後半」の英語になる。書き換えた二つ名はそのまま", () => {
    for (const prefix of EPITHET_PREFIXES) {
      for (const title of EPITHET_TITLES) {
        expect(epithetInEnglish(`${prefix}${title}`)).toBe(
          `${EPITHET_PREFIXES_EN[prefix]} ${EPITHET_TITLES_EN[title]}`,
        );
      }
    }
    expect(epithetInEnglish("疾風の魔術師")).toBe("Gale Wizard");
    expect(epithetInEnglish("月影の月")).toBe("Moonlit Moon");
    for (const free of ["王", "疾風の", "疾風の社長", "", "Gale Wizard"]) expect(epithetInEnglish(free)).toBe(free);
  });

  it("表示名の先頭の〈二つ名〉だけを英語にし、名前はそのまま（名前に〈〉があっても訳さない）", () => {
    expect(displayNameInEnglish("〈疾風の魔術師〉田中")).toBe("〈Gale Wizard〉田中");
    expect(displayNameInEnglish("〈幹事〉〈疾風の魔術師〉")).toBe("〈幹事〉〈疾風の魔術師〉");
    expect(displayNameInEnglish("〈王〉〈疾風の魔術師〉")).toBe("〈王〉〈疾風の魔術師〉");
    expect(displayNameInEnglish("〈月影の月〉〈疾風の魔術師〉")).toBe("〈Moonlit Moon〉〈疾風の魔術師〉");
    expect(displayNameInEnglish("田中")).toBe("田中");
    expect(displayNameInEnglish("???")).toBe("???");
  });
});

describe("updateUserRequestSchema", () => {
  it("name と epithet のどちらも無い場合は拒否する", () => {
    expect(updateUserRequestSchema.safeParse({}).success).toBe(false);
    expect(updateUserRequestSchema.safeParse({ epithet: "王" }).success).toBe(true);
  });
});
