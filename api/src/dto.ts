import {
  arrangeScheduleColumns,
  type CurrentGameDto,
  formatDisplayName,
  type GameDto,
  isPinLocked,
  keywordAttemptsLeft,
  type PhotoStatus,
  type RoundDto,
  type Rules,
  roundEndsAt,
  roundRevealEndsAt,
  type ScheduleItemDto,
  type Settings,
  type TokenDto,
  type UserDto,
} from "@partally/shared";
import { currentAnswers } from "./current-answers.js";
import type {
  EventEndRecord,
  GameAnswerRecord,
  GameRecord,
  PhotoRecord,
  RoundRecord,
  ScheduleItemRecord,
  TokenRecord,
  UserRecord,
} from "./repository.js";
import {
  calculatePoints,
  countedAnswers,
  countsAtEnd,
  type GameStats,
  isAudienceAll,
  isKeywordCorrect,
} from "./scoring.js";

/** 参加者・管理画面に出す写真（削除済みの記録は出さない） */
export type VisiblePhoto = PhotoRecord & { status: PhotoStatus };

export function isVisible(photo: PhotoRecord): photo is VisiblePhoto {
  return photo.status !== "deleted";
}

/** end があれば、写真・お気に入りの数とポイントは終了した時点のもの */
export function toUserDto(user: UserRecord, settings: Settings, game: GameStats, end?: EventEndRecord): UserDto {
  const counted = countsAtEnd(user, end);
  return {
    userId: user.userId,
    name: user.name,
    epithet: user.epithet,
    displayName: formatDisplayName(user.epithet, user.name),
    status: user.status,
    uploadCount: user.uploadCount,
    approvedCount: counted.approvedCount,
    favoritesGiven: counted.favoritesGiven,
    favoritesReceived: counted.favoritesReceived,
    gamePoints: game.points,
    points: calculatePoints(counted, settings, game),
    pin: !user.pinHash ? "none" : isPinLocked(user.pinFailures) ? "locked" : "set",
    ...(user.excluded ? { excluded: true } : {}),
    createdAt: user.createdAt,
  };
}

/**
 * 参加者本人に返すユーザ情報。ポイントを伏せている間は、ポイントとその元になる選ばれた数を含めない。
 * ゲームの点数を伏せている間は、ゲームの点数と点数が入ったものを含めない
 */
export function toParticipantUserDto(
  user: UserRecord,
  settings: Settings,
  game: GameStats,
  end?: EventEndRecord,
): UserDto {
  // 暗証番号の状態と、ランキング・景品の対象外かどうかは管理画面だけに返す
  const {
    points,
    favoritesReceived,
    gamePoints,
    pin: _pin,
    excluded: _excluded,
    ...rest
  } = toUserDto(user, settings, game, end);
  return {
    ...rest,
    ...(settings.showPoints ? { points, favoritesReceived } : {}),
    ...(settings.showGamePoints ? { gamePoints, gameAwards: game.awards } : {}),
  };
}

export function toScheduleItemDto(item: ScheduleItemRecord, column: number): ScheduleItemDto {
  return {
    itemId: item.itemId,
    title: item.title,
    detail: item.detail,
    startMinute: item.startMinute,
    durationMinutes: item.durationMinutes,
    column,
    hidden: item.hidden === true,
    ...(item.color ? { color: item.color } : {}),
    ...(item.columnName ? { columnName: item.columnName } : {}),
    ...(item.roundId ? { roundId: item.roundId } : {}),
  };
}

/** 開始時刻の早い順（同じなら作った順）。列は幹事が置いた列（何もない列は詰める） */
export function sortSchedule(items: ScheduleItemRecord[]): ScheduleItemDto[] {
  const columns = arrangeScheduleColumns(items);
  return [...items]
    .sort((a, b) => a.startMinute - b.startMinute)
    .map((item) => toScheduleItemDto(item, columns.get(item.itemId) ?? 0));
}

type ImageUrlOf = (imageId: string | undefined) => string | undefined;

export function toGameDto(
  game: GameRecord,
  savedAnswers: GameAnswerRecord[],
  imageUrlOf: ImageUrlOf,
  roundId?: string,
): GameDto {
  const allAnswers = currentAnswers(game, savedAnswers);
  const answers = countedAnswers(game, allAnswers);
  const counts = new Map<string, number>();
  // 選択肢ごとに選んだ人数（ドボンは 1 人がいくつも選ぶので、選んだ選択肢ごとに数える）
  for (const a of answers) {
    for (const id of a.choiceId ? [a.choiceId] : (a.choiceIds ?? [])) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return {
    gameId: game.gameId,
    ...(roundId ? { roundId } : {}),
    format: game.format,
    name: game.name,
    description: game.description,
    imageId: game.imageId,
    imageUrl: imageUrlOf(game.imageId),
    answerText: game.answerText ?? "",
    answerImageId: game.answerImageId,
    answerImageUrl: imageUrlOf(game.answerImageId),
    status: game.status,
    slots: game.slots.map((s) => ({ slotId: s.slotId, name: s.name, points: s.points, userIds: [...s.userIds] })),
    choices: game.choices.map((ch) => ({
      ...ch,
      imageUrl: imageUrlOf(ch.imageId),
      answerCount: counts.get(ch.choiceId) ?? 0,
    })),
    ranks: game.ranks.map((r) => ({ ...r })),
    correctNumber: game.correctNumber,
    overIsOut: game.overIsOut === true,
    voterPoints: game.voterPoints,
    majorityPoints: game.majorityPoints,
    minorityPoints: game.minorityPoints,
    responderPoints: game.responderPoints,
    audiencePoints: game.audiencePoints,
    audienceAll: isAudienceAll(game),
    responderId: game.responderId,
    verdict: game.verdict,
    keyword: game.keyword,
    keywordAliases: game.keywordAliases ?? [],
    keywordMaxAttempts: game.keywordMaxAttempts,
    drawOrder: game.drawOrder,
    answerCount: answers.length,
    storedAnswerCount: allAnswers.length,
    createdAt: game.createdAt,
    openedAt: game.openedAt,
    updatedAt: game.updatedAt,
    confirmedAt: game.confirmedAt,
  };
}

/** 参加者に返す開催中のゲーム。点数（何をしたら何点か）・正解・合言葉・誰がどの枠に入ったかは含めない（CurrentGameDto） */
export function toCurrentGameDto(
  game: GameRecord,
  answer:
    | Pick<
        GameAnswerRecord,
        "choiceId" | "choiceIds" | "value" | "targetUserId" | "text" | "entry" | "role" | "missCount"
      >
    | undefined,
  imageUrlOf: ImageUrlOf,
  /** 代表チャレンジの回答者（承認した後だけ） */
  responder?: CurrentGameDto["responder"],
): CurrentGameDto {
  // 代表チャレンジは、回答者が決まるまで問題文と画像を返さない（答えを知っている人だけが立候補しないように。#427）
  const hidden = game.format === "challenge" && responder === undefined;
  const role = answer?.role === "none" ? undefined : answer?.role;
  // 全員を観客にするゲームでは、回答者が決まったら回答者以外の全員が観客になる（#457）
  const audienceAll = isAudienceAll(game);
  return {
    gameId: game.gameId,
    format: game.format,
    name: game.name,
    description: hidden ? "" : game.description,
    imageUrl: hidden ? undefined : imageUrlOf(game.imageId),
    choices: game.choices.map(({ choiceId, text, imageId }) => ({ choiceId, text, imageUrl: imageUrlOf(imageId) })),
    openedAt: game.openedAt,
    myChoiceId: answer?.choiceId,
    myChoiceIds: answer?.choiceIds,
    myValue: answer?.value,
    myTargetUserId: answer?.targetUserId,
    // 合言葉そのものは返さず、正解したかだけ返す
    myKeywordCorrect: game.format === "keyword" ? isKeywordCorrect(game, answer?.text) : undefined,
    // 回数を決めているときだけ、あと何回答えられるか（合言葉そのものや、ほかの人の回数は返さない）
    myKeywordAttemptsLeft:
      game.format === "keyword" ? keywordAttemptsLeft(game.keywordMaxAttempts, answer?.missCount) : undefined,
    myEntry: game.format === "lottery" ? answer?.entry === true : undefined,
    // 回答者が決まったら、選ばれなかった希望者は観客になる
    ...(game.format === "challenge"
      ? {
          myRole: responder ? (responder.me ? "responder" : audienceAll || role ? "audience" : undefined) : role,
          audienceAll,
          responder,
        }
      : {}),
  };
}

export function toRules(settings: Settings, end?: EventEndRecord): Rules {
  // 写真の公開方法と、管理画面のランキングの開始時刻、参加者のログインを止めるか（止めている間は参加者に何も返さない。#490）は返さない
  const {
    moderation: _moderation,
    rankingFromTime: _rankingFromTime,
    participantLoginClosed: _participantLoginClosed,
    ...rules
  } = settings;
  return { ...rules, ...(end ? { eventEndedAt: end.endedAt } : {}) };
}

export function toRoundDto(round: RoundRecord): RoundDto {
  return {
    roundId: round.roundId,
    name: round.name,
    mode: round.mode ?? "all",
    gameIds: round.gameIds,
    status: round.status,
    ...(round.timeLimitSeconds ? { timeLimitSeconds: round.timeLimitSeconds } : {}),
    ...(roundEndsAt(round) ? { endsAt: roundEndsAt(round) } : {}),
    ...(round.revealSeconds ? { revealSeconds: round.revealSeconds } : {}),
    ...(roundRevealEndsAt(round) ? { revealEndsAt: roundRevealEndsAt(round) } : {}),
    openedAt: round.openedAt,
    confirmedAt: round.confirmedAt,
    createdAt: round.createdAt,
    updatedAt: round.updatedAt,
  };
}

export function toTokenDto(token: TokenRecord, user?: UserRecord): TokenDto {
  return {
    token: token.token,
    label: token.label,
    status: token.status,
    userId: token.userId,
    displayName: user ? formatDisplayName(user.epithet, user.name) : undefined,
    createdAt: token.createdAt,
    boundAt: token.boundAt,
  };
}
