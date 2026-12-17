import { randomInt } from "node:crypto";
import { createRepository } from "./aws.js";
import { createRoundExpiry } from "./round-expiry.js";
import { checkRoundTimer, type RoundTimerInput } from "./round-timer.js";
import { waitToSettle } from "./settle.js";

const repo = createRepository();
const now = () => new Date();
const { expireRound } = createRoundExpiry({ repo, now, rand: (max) => randomInt(max), settle: waitToSettle });

/** 制限時間のあるラウンドの見張り（Step Functions の RoundTimer）から呼ばれる（#443） */
export const handler = async (event: RoundTimerInput) => {
  const result = await checkRoundTimer({ repo, now, expireRound }, event);
  console.log(JSON.stringify({ roundTimer: result }));
  return result;
};
