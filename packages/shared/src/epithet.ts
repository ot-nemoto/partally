/** 二つ名の前半（形容）。社内向けなので、からかい・容姿・属性に触れる語は入れない */
export const EPITHET_PREFIXES = [
  "疾風の",
  "紅蓮の",
  "蒼穹の",
  "白銀の",
  "黄金の",
  "漆黒の",
  "翠玉の",
  "暁の",
  "黄昏の",
  "月影の",
  "星降る",
  "雷鳴の",
  "氷結の",
  "灼熱の",
  "深淵の",
  "天空の",
  "大地の",
  "大海の",
  "森羅の",
  "百戦錬磨の",
  "不屈の",
  "孤高の",
  "神速の",
  "無敵の",
  "伝説の",
  "幻の",
  "眠れる",
  "目覚めし",
  "微笑みの",
  "陽だまりの",
  "真夜中の",
  "朝焼けの",
  "春風の",
  "夏空の",
  "秋月の",
  "冬晴れの",
  "虹色の",
  "鋼鉄の",
  "水晶の",
  "疾走する",
  "舞い踊る",
  "歌う",
  "さすらいの",
  "約束の",
  "希望の",
  "奇跡の",
  "宴の",
  "乾杯の",
  "全力の",
  "常勝の",
] as const;

/** 二つ名の後半（称号） */
export const EPITHET_TITLES = [
  "魔術師",
  "剣士",
  "騎士",
  "賢者",
  "勇者",
  "旅人",
  "吟遊詩人",
  "錬金術師",
  "狩人",
  "守護者",
  "預言者",
  "航海士",
  "冒険者",
  "侍",
  "忍",
  "軍師",
  "料理人",
  "職人",
  "番人",
  "覇者",
  "王",
  "女王",
  "皇帝",
  "獅子",
  "龍",
  "鳳凰",
  "狼",
  "鷹",
  "虎",
  "白鳥",
  "黒猫",
  "流れ星",
  "彗星",
  "太陽",
  "月",
  "嵐",
  "稲妻",
  "旋風",
  "炎",
  "風",
  "司令塔",
  "切り札",
  "エース",
  "ルーキー",
  "マエストロ",
  "スナイパー",
  "ファンタジスタ",
  "ムードメーカー",
  "盛り上げ役",
  "幹事",
] as const;

export const EPITHET_MAX_LENGTH = 20;

/** 0 以上 max 未満の整数を返す乱数関数。テストで差し替えられるようにする */
export type RandomInt = (max: number) => number;

export function randomEpithet(randomInt: RandomInt): string {
  const prefix = EPITHET_PREFIXES[randomInt(EPITHET_PREFIXES.length)];
  const title = EPITHET_TITLES[randomInt(EPITHET_TITLES.length)];
  return `${prefix}${title}`;
}

export function formatDisplayName(epithet: string, name: string): string {
  return `〈${epithet}〉${name}`;
}

/** 二つ名の前半の英訳（EPITHET_PREFIXES と同じ並び。英語では称号の前に置く。#465） */
export const EPITHET_PREFIXES_EN: Record<(typeof EPITHET_PREFIXES)[number], string> = {
  疾風の: "Gale",
  紅蓮の: "Crimson",
  蒼穹の: "Azure",
  白銀の: "Silver",
  黄金の: "Golden",
  漆黒の: "Jet-Black",
  翠玉の: "Emerald",
  暁の: "Dawn",
  黄昏の: "Twilight",
  月影の: "Moonlit",
  星降る: "Starfall",
  雷鳴の: "Thunder",
  氷結の: "Frozen",
  灼熱の: "Blazing",
  深淵の: "Abyssal",
  天空の: "Sky",
  大地の: "Earth",
  大海の: "Ocean",
  森羅の: "Forest",
  百戦錬磨の: "Veteran",
  不屈の: "Unyielding",
  孤高の: "Lone",
  神速の: "Lightning-Fast",
  無敵の: "Invincible",
  伝説の: "Legendary",
  幻の: "Phantom",
  眠れる: "Sleeping",
  目覚めし: "Awakened",
  微笑みの: "Smiling",
  陽だまりの: "Sunny",
  真夜中の: "Midnight",
  朝焼けの: "Sunrise",
  春風の: "Spring Breeze",
  夏空の: "Summer Sky",
  秋月の: "Autumn Moon",
  冬晴れの: "Winter Sun",
  虹色の: "Rainbow",
  鋼鉄の: "Steel",
  水晶の: "Crystal",
  疾走する: "Racing",
  舞い踊る: "Dancing",
  歌う: "Singing",
  さすらいの: "Wandering",
  約束の: "Promised",
  希望の: "Hopeful",
  奇跡の: "Miracle",
  宴の: "Feasting",
  乾杯の: "Toasting",
  全力の: "All-Out",
  常勝の: "Ever-Winning",
};

/** 二つ名の後半の英訳（EPITHET_TITLES と同じ並び。#465） */
export const EPITHET_TITLES_EN: Record<(typeof EPITHET_TITLES)[number], string> = {
  魔術師: "Wizard",
  剣士: "Swordfighter",
  騎士: "Knight",
  賢者: "Sage",
  勇者: "Hero",
  旅人: "Traveler",
  吟遊詩人: "Bard",
  錬金術師: "Alchemist",
  狩人: "Hunter",
  守護者: "Guardian",
  預言者: "Prophet",
  航海士: "Navigator",
  冒険者: "Adventurer",
  侍: "Samurai",
  忍: "Ninja",
  軍師: "Strategist",
  料理人: "Chef",
  職人: "Artisan",
  番人: "Gatekeeper",
  覇者: "Champion",
  王: "King",
  女王: "Queen",
  皇帝: "Emperor",
  獅子: "Lion",
  龍: "Dragon",
  鳳凰: "Phoenix",
  狼: "Wolf",
  鷹: "Hawk",
  虎: "Tiger",
  白鳥: "Swan",
  黒猫: "Black Cat",
  流れ星: "Shooting Star",
  彗星: "Comet",
  太陽: "Sun",
  月: "Moon",
  嵐: "Storm",
  稲妻: "Lightning",
  旋風: "Whirlwind",
  炎: "Flame",
  風: "Wind",
  司令塔: "Playmaker",
  切り札: "Trump Card",
  エース: "Ace",
  ルーキー: "Rookie",
  マエストロ: "Maestro",
  スナイパー: "Sniper",
  ファンタジスタ: "Fantasista",
  ムードメーカー: "Mood Maker",
  盛り上げ役: "Hype Master",
  幹事: "Organizer",
};

/**
 * 二つ名を英語にする（#465）。抽選の前半と後半の組み合わせなら「前半 後半」の英語にし、
 * 幹事が書き換えて組み合わせでなくなったものは、そのまま返す
 */
export function epithetInEnglish(epithet: string): string {
  for (const prefix of EPITHET_PREFIXES) {
    if (!epithet.startsWith(prefix)) continue;
    const title = epithet.slice(prefix.length);
    if (Object.hasOwn(EPITHET_TITLES_EN, title)) {
      return `${EPITHET_PREFIXES_EN[prefix]} ${EPITHET_TITLES_EN[title as (typeof EPITHET_TITLES)[number]]}`;
    }
  }
  return epithet;
}

/**
 * 表示名（formatDisplayName の形）の先頭の〈二つ名〉を英語にする。名前は、〈〉を含んでいてもそのまま（#465）。
 * 1 人分の表示名に使う（並べた名前は 1 人ずつ渡す）
 */
export function displayNameInEnglish(displayName: string): string {
  return displayName.replace(/^〈([^〈〉]*)〉/, (_, epithet: string) => `〈${epithetInEnglish(epithet)}〉`);
}
