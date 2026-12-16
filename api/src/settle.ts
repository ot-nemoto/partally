/** 結果整合の索引（GSI）に、直前の書き込みが出るまで待つ間（通常は 1 秒もかからない） */
const SETTLE_MS = 1000;

export const waitToSettle = () => new Promise<void>((resolve) => setTimeout(resolve, SETTLE_MS));
