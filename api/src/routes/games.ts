import {
  allowsChallengeInRound,
  approveResponderRequestSchema,
  type ChallengeRole,
  type CurrentGameDto,
  type CurrentGameResponse,
  type EventAnnouncement,
  finishRoundRequestSchema,
  formatDisplayName,
  GAME_FORMAT_RULES,
  type GameAnswerResponse,
  type GameRequest,
  type GameResultDto,
  type GameResultsResponse,
  type GameRevealDto,
  type GameRevealsResponse,
  gameAnswerRequestSchema,
  gameConfirmProblem,
  gameRequestSchema,
  gameStartProblem,
  hasGameAnswers,
  idSchema,
  judgeChallengeRequestSchema,
  keywordAttemptsLeft,
  majorityResultText,
  nextQuestionRequestSchema,
  type RoundResponse,
  type RoundResultDto,
  type RoundsResponse,
  roundEndsAt,
  roundFinish,
  roundOrderRequestSchema,
  roundProgress,
  roundRequestSchema,
  roundRevealEndsAt,
  stopRoundRequestSchema,
  tallyMajority,
} from "@partally/shared";
import type { Context, Hono } from "hono";
import { currentAnswer, currentAnswers } from "../current-answers.js";
import { toCurrentGameDto, toGameDto, toRoundDto } from "../dto.js";
import { type Env, fail, parseBody } from "../http.js";
import {
  type ChallengeJudgement,
  GameAlreadyOpenError,
  type GameAnswerRecord,
  type GameChoice,
  type GameRank,
  type GameRecord,
  type GameSlot,
  InvalidStateError,
  NotFoundError,
  type RoundRecord,
  type RoundStep,
} from "../repository.js";
import { createRoundExpiry } from "../round-expiry.js";
import {
  challengeAudience,
  countedAnswers,
  type GameWithAnswers,
  gameResults,
  isAudienceAll,
  isKeywordCorrect,
} from "../scoring.js";
import type { AppContext } from "./context.js";

const GAME_CONFLICT_MESSAGE = "ほかの画面でこのゲームが変更されました。開き直してから直してください";
/** 制限時間を過ぎていたので、押した操作の前にしたこと（expireRound）の知らせ */
const ROUND_TIME_UP_MESSAGE = {
  ended: "制限時間になったため、ラウンドは終了しました",
  advanced: "制限時間になったため、次の問題に切り替わりました",
  revealing: "制限時間になったため、今の問題を終了して答えを出しています",
};

/** 数値予想の点数の範囲を、順位の小さい順に */
function sortRanks(ranks: GameRank[]): GameRank[] {
  return [...ranks].sort((a, b) => a.from - b.from).map(({ from, to, points }) => ({ from, to, points }));
}

export function registerGameRoutes(app: Hono<Env>, ctx: AppContext) {
  const {
    repo,
    now,
    rand,
    newId,
    settle,
    imageUrlOf,
    gamesWithAnswers,
    requireUser,
    removeImages,
    createImageUpload,
    attachImages,
    startRoundTimer,
  } = ctx;
  const { expireRound, drawLottery } = createRoundExpiry({ repo, now, rand, settle });

  /** 代表チャレンジの回答者（承認した後だけ）。名前は今の表示名 */
  const responderOf = async (game: GameRecord, me: string): Promise<CurrentGameDto["responder"]> => {
    if (game.responderId === undefined) return undefined;
    const user = await repo.getUser(game.responderId);
    return { displayName: user ? formatDisplayName(user.epithet, user.name) : "?", me: game.responderId === me };
  };

  /**
   * 代表チャレンジに参加する・取り消す（#427）。押した時点で確定し、回答者が決まるまでは何度でも変えられる。
   * 変えるたびに時刻を付け直すので、希望者の順番は後ろになる（同じものを押し直したときは変えない）。
   * 全員が一斉に押すので、ゲームのアイテムを含むトランザクションにはしない。保存した後にゲームを読み直し、
   * その間に回答者が決まっていたら元に戻して断る（締め切った後の参加を残さない）
   */
  const joinChallenge = async (c: Context, game: GameRecord, userId: string, role: ChallengeRole) => {
    const closed = () => fail(c, 409, "game_closed", "回答者が決まったため、参加を締め切りました");
    if (game.responderId !== undefined) return closed();
    for (let tries = 0; ; tries++) {
      const existing = currentAnswer(game, await repo.getGameAnswer(userId, game.gameId, { consistent: true }));
      // 前の参加を読んだ後でも確かめる。承認の後に保存された参加（同じ人のもう 1 つの操作が、これから元に戻すもの）を
      // 「前の参加」として上書きし、元に戻すときに残してしまわないように（#429）
      if ((await repo.getGame(game.gameId))?.responderId !== undefined) return closed();
      if ((existing?.role ?? "none") === role) {
        return c.json({ game: toCurrentGameDto(game, existing, imageUrlOf) } satisfies GameAnswerResponse);
      }
      const answer: GameAnswerRecord = { gameId: game.gameId, userId, role, answeredAt: now().toISOString() };
      try {
        await repo.putGameAnswer(answer, { answeredAt: existing?.answeredAt, staleBefore: game.answersFrom });
      } catch (e) {
        if (!(e instanceof InvalidStateError)) throw e;
        if (tries >= 4) return fail(c, 409, "invalid_state", "続けて送られました。もう一度押してください");
        continue;
      }
      const after = await repo.getGame(game.gameId);
      if (after?.responderId === undefined) {
        return c.json({ game: toCurrentGameDto(game, answer, imageUrlOf) } satisfies GameAnswerResponse);
      }
      await repo
        .putGameAnswer(existing ?? { ...answer, role: "none" }, { answeredAt: answer.answeredAt })
        .catch((e) => {
          // 同じ人の別の操作が先に変えていたら、そちらが自分で元に戻す
          if (!(e instanceof InvalidStateError)) throw e;
        });
      return closed();
    }
  };

  const eventAnnouncement = async (): Promise<EventAnnouncement> => {
    const end = await repo.getEventEnd();
    if (!end) return {};
    const { homeRankVisible, homePrizeVisible, homeRaceVisible } = await repo.getSettings();
    return { endedAt: end.endedAt, homeRankVisible, homePrizeVisible, homeRaceVisible };
  };

  // 参加者の画面が数秒ごとに呼ぶので、読み込みは最小限にする（開催中の印・ゲーム・自分の答えだけ。
  // 開催中のゲームが無ければ、イベントの終了の記録）
  app.get("/game/current", requireUser, async (c) => {
    const userId = c.get("user").userId;
    const readOpen = async (
      retry = true,
    ): Promise<{
      round?: RoundRecord;
      games: (GameRecord | undefined)[];
      endsAt?: string;
    }> => {
      const state = await repo.getOpenState();
      const [round, games] = await Promise.all([
        state?.roundId ? repo.getRound(state.roundId) : undefined,
        Promise.all((state?.gameIds ?? []).map((id) => repo.getGame(id))),
      ]);
      // 印・ラウンド・ゲームを読む間に次の問題へ進むと、前の問題（終了済み）と次の問題の時刻が混ざる。混ざっていたら一度だけ読み直す
      // （時間になると、参加者の確認が切り替えの瞬間に重なるため。#421）。答えを出している間（#482）は出している問題が無いのが正しいので、
      // 問題が無いのに今の問題の時間がまだ残っているときだけ混ざったとみなす（答えを出している間に毎回読み直さないため）
      const torn =
        round?.mode === "sequential" &&
        round.questionOpenedAt !== undefined &&
        (games.length > 0
          ? !games.some((g) => g?.status === "open" && g.openedAt === round.questionOpenedAt)
          : (roundEndsAt(round) ?? "") > now().toISOString());
      if (torn && retry) return readOpen(false);
      return { round, games, endsAt: round ? roundEndsAt(round) : undefined };
    };
    const isTimeUp = (endsAt?: string) => endsAt !== undefined && now().toISOString() >= endsAt;
    let { round, games, endsAt } = await readOpen();
    /** 1 問ずつ出すラウンドで、時間になって答えを出している間（出している問題が無く、答えを出し終える前。#482） */
    const revealingUntil = () => {
      const until = round?.mode === "sequential" && games.length === 0 ? roundRevealEndsAt(round) : undefined;
      return until && !isTimeUp(until) ? until : undefined;
    };
    // 制限時間を過ぎたラウンドは、ここで終了する（幹事が画面を開いていなくても終わるように）。
    // 1 問ずつ出すラウンドは次の問題に切り替わるので、読み直してその問題を返す（ほかの人が先に切り替えたときも同じ。#421）。
    // ほかの人が先に終了した・終了できない問題があって終わらないときも、答えは受け付けないので、終わったとして返す。
    // 答えを出している間は、出し終えるまで進めることが無いので、中のゲームを読まない（数秒ごとに呼ばれるため）
    if (isTimeUp(endsAt) && !revealingUntil()) {
      await expireRound(round);
      if (round?.mode === "sequential") ({ round, games, endsAt } = await readOpen());
      else games = [];
      if (isTimeUp(endsAt)) games = [];
    }
    const open = games.filter((g): g is GameRecord => g?.status === "open");
    // 1 問なら自分の答えを 1 件だけ読み、ラウンドなら自分の答えをまとめて 1 回で読む（数秒ごとに呼ばれるため）
    const answers =
      open.length > 1 ? new Map((await repo.listGameAnswersByUser(userId)).map((a) => [a.gameId, a])) : undefined;
    // 開催中のゲームが無いときだけ、イベントの終了と発表の状態を添える（#435）。数秒ごとに呼ばれるので、設定は終了した後だけ読む
    const event = open.length === 0 ? await eventAnnouncement() : undefined;
    const dtos = await Promise.all(
      open.map(async (game) => {
        if (!hasGameAnswers(game)) return toCurrentGameDto(game, undefined, imageUrlOf);
        const answer = answers ? answers.get(game.gameId) : await repo.getGameAnswer(userId, game.gameId);
        return toCurrentGameDto(game, currentAnswer(game, answer), imageUrlOf, await responderOf(game, userId));
      }),
    );
    return c.json({
      game: dtos[0] ?? null,
      games: dtos,
      // 1 問ずつ出すラウンドの問題は、1 問だけで開始したゲームと同じに見せる（ラウンドの名前は付けない）
      ...(round && round.mode !== "sequential" && dtos.length > 0
        ? { round: { roundId: round.roundId, name: round.name } }
        : {}),
      ...(endsAt && dtos.length > 0 ? { endsAt } : {}),
      ...(revealingUntil() ? { revealEndsAt: revealingUntil() } : {}),
      ...(event ? { event } : {}),
    } satisfies CurrentGameResponse);
  });

  app.put("/game/:gameId/answer", requireUser, async (c) => {
    const body = await parseBody(c, gameAnswerRequestSchema);
    if (!body.ok) return body.response;
    const game = await repo.getGame(c.req.param("gameId") ?? "");
    if (!game) return fail(c, 404, "not_found");
    const { choiceId, choiceIds, value, targetUserId, text, entry, role } = body.data;
    const userId = c.get("user").userId;
    // 形式ごとに決まった項目で答える（形式に合わない答えや、結果入力への答えは受け付けない）
    const field = GAME_FORMAT_RULES[game.format].answerField;
    const fits = field !== undefined && body.data[field] !== undefined;
    if (!fits) return fail(c, 400, "bad_request", "このゲームには、その形では答えられません");
    if (game.status !== "open") return fail(c, 409, "game_closed");
    // 制限時間を過ぎたラウンドの問題には答えられない（ついでにラウンドを終了する・次の問題に切り替える）
    const state = await repo.getOpenState();
    const round = state?.roundId ? await repo.getRound(state.roundId) : undefined;
    const inRound = round?.gameIds.includes(game.gameId);
    // ゲームを読んだ後に終わった・次の問題へ進んでいたら、答えは受け付けない（終わったラウンドや次の問題の制限時間では確かめられない。
    // 受け付けると、決定済みと見えるのにポイントが入らない。#421・#424）
    if (!state?.gameIds.includes(game.gameId) || (round && round.status !== "open")) return fail(c, 409, "game_closed");
    // 印を読んだ後、ラウンドを読む前に進んでいたときも同じ（今の問題を出した時刻が、読んだゲームの開始の時刻と違う）
    const movedOn =
      inRound &&
      round?.mode === "sequential" &&
      round.questionOpenedAt !== undefined &&
      round.questionOpenedAt !== game.openedAt;
    if (movedOn) return fail(c, 409, "game_closed");
    const endsAt = inRound ? roundEndsAt(round!) : undefined;
    // 答えの時刻は、開催中と制限時間を確かめたこの時刻にする（#458）。この後に読み取り（合言葉の前の答え・投票の相手など）で
    // 時間がかかって保存が締め切りを過ぎても、受け付けた答えは締め切りの前の時刻になり、ポイントに数える
    const at = now().toISOString();
    if (endsAt && at >= endsAt) {
      await expireRound(round);
      return fail(c, 409, "game_closed", "制限時間を過ぎたため、答えを受け付けられません");
    }
    if (role !== undefined) return joinChallenge(c, game, userId, role);
    if (choiceId !== undefined && !game.choices.some((ch) => ch.choiceId === choiceId)) {
      return fail(c, 400, "bad_request", "選択肢がありません");
    }
    if (choiceIds !== undefined && !choiceIds.every((id) => game.choices.some((ch) => ch.choiceId === id))) {
      return fail(c, 400, "bad_request", "選択肢がありません");
    }
    if (targetUserId !== undefined) {
      if (targetUserId === userId) return fail(c, 400, "bad_request", "自分には投票できません");
      const target = await repo.getUser(targetUserId);
      if (target?.status !== "active") return fail(c, 400, "bad_request", "その人には投票できません");
    }
    if (text !== undefined) {
      // 合言葉は、正解したら言葉を保存する。不正解は言葉を残さず、不正解の回数（missCount）だけ足す
      // （今ある答えはそのまま残す。合言葉を直す前の正解は、合言葉を戻せばまた数えられるように）。
      // 正解した後は、最初に正解した時刻のまま。答えられる回数を決めていれば、使い切った後は正解でも受け付けない
      // 続けて・同時に送られても、先の正解の時刻を上書きせず回数も取りこぼさないよう、強い整合性で読み、
      // 時刻と不正解の回数が読んだときのままなら保存する（変わっていたら読み直してやり直す）
      const correct = isKeywordCorrect(game, text);
      for (let tries = 0; ; tries++) {
        const existing = currentAnswer(game, await repo.getGameAnswer(userId, game.gameId, { consistent: true }));
        if (isKeywordCorrect(game, existing?.text)) {
          return c.json({ game: toCurrentGameDto(game, existing, imageUrlOf), correct });
        }
        if (keywordAttemptsLeft(game.keywordMaxAttempts, existing?.missCount) === 0) {
          return fail(c, 409, "already_answered");
        }
        const missCount = (existing?.missCount ?? 0) + 1;
        const answer: GameAnswerRecord = correct
          ? { gameId: game.gameId, userId, text, missCount: existing?.missCount, answeredAt: at }
          : existing
            ? { ...existing, missCount }
            : { gameId: game.gameId, userId, missCount, answeredAt: at };
        try {
          await repo.putGameAnswer(answer, {
            answeredAt: existing?.answeredAt,
            missCount: existing?.missCount,
            staleBefore: game.answersFrom,
          });
        } catch (e) {
          // 同時に送られた別の答えが先に保存された（読み直して、その上でもう一度）
          if (!(e instanceof InvalidStateError)) throw e;
          if (tries >= 4) return fail(c, 409, "invalid_state", "続けて送られました。もう一度送ってください");
          continue;
        }
        return c.json({ game: toCurrentGameDto(game, answer, imageUrlOf), correct });
      }
    }
    // 答えは「決定」で 1 回だけ（答え直せない）。既に答えていれば 409 にし、先の答えのまま
    // 時刻は開催中と制限時間を確かめたときのもの（#458）。保存が締め切りの後になっても、受け付けた答えは数える
    const answer = {
      gameId: game.gameId,
      userId,
      choiceId,
      // ドボンの選択肢は、選択肢の順にそろえて保存する
      choiceIds: choiceIds && game.choices.map((ch) => ch.choiceId).filter((id) => choiceIds.includes(id)),
      value,
      targetUserId,
      text,
      entry,
      answeredAt: at,
    };
    try {
      await repo.putGameAnswer(answer, { answeredAt: undefined, staleBefore: game.answersFrom });
    } catch (e) {
      if (!(e instanceof InvalidStateError)) throw e;
      return fail(c, 409, "already_answered");
    }
    return c.json({
      game: toCurrentGameDto(game, answer, imageUrlOf),
      ...(text !== undefined ? { correct: true } : {}),
    });
  });

  // 終了したラウンドの結果（設定で見せるときだけ。見せないときは空にする）。ラウンドに入っていないゲームと、
  // 開催中のラウンドの中のゲーム（1 問ずつ出すラウンドで終えた問題を含む）は返さない（#382）
  app.get("/game-results", requireUser, async (c) => {
    const settings = await repo.getSettings();
    if (!settings.gameResultsVisible) return c.json({ rounds: [] } satisfies GameResultsResponse);
    const me = c.get("user").userId;
    const [entries, end, users, allRounds] = await Promise.all([
      gamesWithAnswers(),
      repo.getEventEnd(),
      repo.listUsers(),
      repo.listRounds(),
    ]);
    const confirmedRounds = allRounds
      .filter((r): r is RoundRecord & { confirmedAt: string } => r.status === "confirmed" && !!r.confirmedAt)
      .sort((a, b) => a.confirmedAt.localeCompare(b.confirmedAt));
    const shownGameIds = new Set(confirmedRounds.flatMap((r) => r.gameIds));
    const names = new Map(users.map((u) => [u.userId, formatDisplayName(u.epithet, u.name)]));
    const nameOf = (userId: string) => names.get(userId) ?? "?";
    const shownEntries = entries.filter((e) => shownGameIds.has(e.game.gameId));
    const games: GameResultDto[] = gameResults(shownEntries, end?.endedAt).map(
      ({ game, uncounted, answers, awards }) => {
        const mine = answers.find((a) => a.userId === me);
        // 全員を観客にした代表チャレンジは、押していなくても観客として参加したことにする（#457）
        const inAudience = game.format === "challenge" && challengeAudience(game, answers).includes(me);
        const myAward = awards.find((a) => a.userId === me && a.slotName !== "投票");
        // 結果: 結果入力は枠ごと（枠の順）、ほかは点数が入った順位ごと（点数の高い順）。投票した人の点数は除く
        const groups = new Map<string, { label: string; names: string[]; points: number }>();
        const shown =
          game.format === "result"
            ? awards
            : // 選択肢から選ぶ形式は、誰がどれを選んだかを参加者に見せない（多数決の人数は choiceCounts で見せる。#469）
              // 代表チャレンジは回答者を responder で返す（不正解のときに、観客の全員の名前を並べない）
              // 数値予想は全員の答えの分布（numberValues）と自分の順位を見せ、順位ごとの人は並べない（長くなるため。#474）
              ["quiz", "dobon", "majority", "challenge", "number"].includes(game.format)
              ? []
              : awards.filter((a) => a.points > 0 && a.slotName !== "投票");
        // 多数決の結果（多数派・少数派の選択肢。すべて同じ票数なら引き分け）
        const majority =
          game.format === "majority"
            ? tallyMajority(
                game.choices,
                answers.map((a) => a.choiceId),
              )
            : [];
        for (const a of shown) {
          const group = groups.get(a.slotName) ?? { label: a.slotName, names: [], points: a.points };
          group.names.push(nameOf(a.userId));
          groups.set(a.slotName, group);
        }
        const winners = [...groups.values()];
        if (game.format !== "result") winners.sort((a, b) => b.points - a.points);
        const top = Math.max(0, ...game.choices.map((ch) => ch.points));
        const correctChoices = top > 0 ? game.choices.filter((ch) => ch.points === top) : [];
        const correct =
          game.format === "quiz"
            ? correctChoices.map((ch) => ch.text).join("・") || undefined
            : game.format === "dobon"
              ? game.choices
                  .filter((ch) => ch.points > 0)
                  .map((ch) => ch.text)
                  .join("・") || undefined
              : game.format === "majority"
                ? majorityResultText(game.choices, majority)
                : game.format === "number"
                  ? game.correctNumber?.toString()
                  : game.format === "keyword"
                    ? game.keyword
                    : undefined;
        const myAnswer =
          mine === undefined
            ? undefined
            : game.format === "quiz" || game.format === "majority"
              ? game.choices.find((ch) => ch.choiceId === mine.choiceId)?.text
              : game.format === "dobon"
                ? game.choices
                    .filter((ch) => mine.choiceIds?.includes(ch.choiceId))
                    .map((ch) => ch.text)
                    .join("・") || undefined
                : game.format === "number"
                  ? mine.value?.toString()
                  : game.format === "vote"
                    ? mine.targetUserId && nameOf(mine.targetUserId)
                    : game.format === "keyword"
                      ? mine.text
                      : undefined;
        return {
          gameId: game.gameId,
          name: game.name,
          format: game.format,
          confirmedAt: game.confirmedAt,
          ...(uncounted ? { uncounted } : {}),
          answered: mine !== undefined || inAudience,
          ...(correct !== undefined ? { correct } : {}),
          ...(myAnswer !== undefined ? { myAnswer } : {}),
          ...(game.format === "quiz" && mine && correctChoices.length > 0
            ? { myCorrect: correctChoices.some((ch) => ch.choiceId === mine.choiceId) }
            : {}),
          ...(game.format === "challenge" && game.responderId !== undefined
            ? {
                responder: { displayName: nameOf(game.responderId), correct: game.verdict === "correct" },
                ...(mine || inAudience
                  ? { myRole: me === game.responderId ? ("responder" as const) : ("audience" as const) }
                  : {}),
              }
            : {}),
          ...(myAward && game.format !== "quiz" && game.format !== "challenge" ? { myResult: myAward.slotName } : {}),
          winners: winners.map(({ label, names }) => ({ label, names })),
          // 分布と人数は、名前を付けずに数だけ返す（#469）
          ...(game.format === "number"
            ? {
                numberValues: answers
                  .map((a) => a.value)
                  .filter((v): v is number => v !== undefined)
                  .sort((x, y) => x - y),
              }
            : {}),
          ...(game.format === "majority"
            ? {
                choiceCounts: game.choices.map((ch, i) => ({
                  text: ch.text,
                  count: majority[i]?.votes ?? 0,
                  ...(mine?.choiceId === ch.choiceId ? { mine: true as const } : {}),
                })),
              }
            : {}),
          ...answerOf(game),
        };
      },
    );
    const byId = new Map(games.map((g) => [g.gameId, g]));
    const rounds: RoundResultDto[] = confirmedRounds
      .map((r) => ({
        roundId: r.roundId,
        name: r.name,
        confirmedAt: r.confirmedAt,
        games: r.gameIds.flatMap((id) => byId.get(id) ?? []),
      }))
      .filter((r) => r.games.length > 0);
    return c.json({ rounds } satisfies GameResultsResponse);
  });

  /** 幹事が入れた答え（#481）。入れていなければ空 */
  const answerOf = (game: GameRecord): Pick<GameRevealDto, "answerText" | "answerImageUrl"> => {
    const answerImageUrl = imageUrlOf(game.answerImageId);
    return {
      ...(game.answerText ? { answerText: game.answerText } : {}),
      ...(answerImageUrl ? { answerImageUrl } : {}),
    };
  };

  /**
   * 終わったゲームの答え（#481）。参加者のゲームの画面が、ゲームが終わったとき（と開いたとき）に 1 回だけ読む。
   * ids（画面が最後に出していたゲーム）があれば、それが入っているラウンドが終わっていればラウンドの全問、
   * 終わっていなければ（1 問ずつ出すラウンドの途中）そのゲームだけを見る。ゲームは強い整合性で読み、終わったものだけ返す
   * （終わった直後は一覧（GSI）にまだ出ないことがあるため）。ids が無ければ、一覧からいちばん最近終わったものを探す
   */
  /** 答えを出している（開催中の印に問題が無く、1 問ずつ出すラウンドが開始中の）ラウンド */
  const revealingRound = async () => {
    const state = await repo.getOpenState();
    if (!state?.roundId || state.gameIds.length > 0) return undefined;
    const round = await repo.getRound(state.roundId);
    return round?.status === "open" && round.mode === "sequential" ? round : undefined;
  };

  app.get("/game/reveals", requireUser, async (c) => {
    const ids = [
      ...new Set(
        (c.req.query("ids") ?? "")
          .split(",")
          .filter((id) => idSchema.safeParse(id).success)
          .slice(0, 50),
      ),
    ];
    const rounds = await repo.listRounds();
    let target: { round?: RoundRecord; gameIds: string[] } | undefined;
    // 1 問ずつ出すラウンドで答えを出している間（#482）は、画面が覚えているゲームに関係なく、そのラウンドでいちばん最近終わった問題を出す
    // （答えを出している間に画面を開いた人に、前の問題やほかのゲームの答えを出さないため）
    const revealing = await revealingRound();
    if (revealing) {
      const ended = (await Promise.all(revealing.gameIds.map((id) => repo.getGame(id))))
        .filter((g): g is GameRecord => g?.status === "confirmed" && g.confirmedAt !== undefined)
        .sort((a, b) => b.confirmedAt!.localeCompare(a.confirmedAt!))[0];
      target = { gameIds: ended ? [ended.gameId] : [] };
    } else if (ids.length > 0) {
      const listed = rounds.find((r) => ids.some((id) => r.gameIds.includes(id)));
      const round = listed && (await repo.getRound(listed.roundId));
      target = round?.status === "confirmed" ? { round, gameIds: round.gameIds } : { gameIds: ids };
    } else {
      const inRound = new Set(rounds.flatMap((r) => r.gameIds));
      const latestRound = rounds
        .filter((r) => r.status === "confirmed" && r.confirmedAt)
        .sort((a, b) => b.confirmedAt!.localeCompare(a.confirmedAt!))[0];
      const latestGame = (await repo.listGames())
        .filter((g) => g.status === "confirmed" && g.confirmedAt && !inRound.has(g.gameId))
        .sort((a, b) => b.confirmedAt!.localeCompare(a.confirmedAt!))[0];
      if (latestGame && (!latestRound || latestGame.confirmedAt! > latestRound.confirmedAt!)) {
        target = { gameIds: [latestGame.gameId] };
      } else if (latestRound) target = { round: latestRound, gameIds: latestRound.gameIds };
    }
    const userId = c.get("user").userId;
    const games = await Promise.all((target?.gameIds ?? []).map((id) => repo.getGame(id)));
    const reveals = (
      await Promise.all(
        games.map(async (game): Promise<GameRevealDto[]> => {
          if (game?.status !== "confirmed") return [];
          const answer = answerOf(game);
          // 多数決は正解が無いので、選択肢ごとの人数と多数派・少数派を答えとして、答え欄が空でも出す（誰が選んだかは返さない。#487）
          if (game.format === "majority") {
            // 点数と同じ答え（確定より後に届いた答えを除く）で数える
            const answers = countedAnswers(game, currentAnswers(game, await repo.listGameAnswersByGame(game.gameId)));
            const tally = tallyMajority(
              game.choices,
              answers.map((a) => a.choiceId),
            );
            const mine = answers.find((a) => a.userId === userId)?.choiceId;
            return [
              {
                gameId: game.gameId,
                name: game.name,
                ...answer,
                majorityResult: majorityResultText(game.choices, tally),
                choiceCounts: game.choices.map((ch, i) => ({
                  text: ch.text,
                  count: tally[i]?.votes ?? 0,
                  ...(mine === ch.choiceId ? { mine: true as const } : {}),
                })),
              },
            ];
          }
          return answer.answerText || answer.answerImageUrl
            ? [{ gameId: game.gameId, name: game.name, ...answer }]
            : [];
        }),
      )
    ).flat();
    return c.json({
      ...(target?.round && reveals.length > 0
        ? { round: { roundId: target.round.roundId, name: target.round.name } }
        : {}),
      reveals,
    } satisfies GameRevealsResponse);
  });

  // 投票で選べる人（自分と、紐づけを解除した人を除く）。ゲームの画面を開いたときに 1 回だけ読む
  app.get("/game/:gameId/candidates", requireUser, async (c) => {
    const game = await repo.getGame(c.req.param("gameId") ?? "");
    if (!game) return fail(c, 404, "not_found");
    if (game.format !== "vote") return fail(c, 400, "bad_request", "投票のゲームではありません");
    if (game.status !== "open") return fail(c, 409, "game_closed");
    const me = c.get("user").userId;
    const candidates = (await repo.listUsers())
      .filter((u) => u.status === "active" && u.userId !== me)
      .sort((a, b) => a.name.localeCompare(b.name, "ja") || a.createdAt.localeCompare(b.createdAt))
      .map((u) => ({ userId: u.userId, displayName: formatDisplayName(u.epithet, u.name) }));
    return c.json({ candidates });
  });

  /** ゲームが使っている画像（問題・答え・選択肢） */
  const gameImageIds = (game: Pick<GameRecord, "imageId" | "answerImageId" | "choices">) =>
    [game.imageId, game.answerImageId, ...game.choices.map((ch) => ch.imageId)].filter(
      (id): id is string => id !== undefined,
    );

  app.post("/admin/games/image-upload", createImageUpload);

  app.get("/admin/games", async (c) => {
    await expireOpenRound();
    const entries = await withLiveGames(await gamesWithAnswers());
    const roundOf = roundIdsByGame(await repo.listRounds());
    return c.json({
      games: entries.map(({ game, answers }) => toGameDto(game, answers, imageUrlOf, roundOf.get(game.gameId))),
    });
  });

  /** クイズ形式の答えた人の一覧 */
  app.get("/admin/games/:gameId/answers", async (c) => {
    const game = await repo.getGame(c.req.param("gameId"));
    if (!game) return fail(c, 404, "not_found");
    const answers = currentAnswers(game, await repo.listGameAnswersByGame(game.gameId));
    const ids = new Set(answers.flatMap((a) => (a.targetUserId ? [a.userId, a.targetUserId] : [a.userId])));
    // 代表チャレンジの観客の人数（判定の確認に出す）。全員を観客にするゲームで、まだ一覧が無ければ今の登録者で数える（#457）
    const { responderId } = game;
    const audienceCount =
      game.format !== "challenge" || responderId === undefined
        ? undefined
        : isAudienceAll(game) && game.audienceIds === undefined
          ? (await audienceNow(responderId)).length
          : challengeAudience(game, countedAnswers(game, answers)).length;
    const users = new Map((await repo.getUsers([...ids])).map((u) => [u.userId, u]));
    const nameOf = (userId: string | undefined) => {
      const user = userId === undefined ? undefined : users.get(userId);
      return user ? formatDisplayName(user.epithet, user.name) : undefined;
    };
    return c.json({
      game: toGameDto(game, answers, imageUrlOf, await roundIdOf(game.gameId)),
      answers: answers
        .sort((a, b) => a.answeredAt.localeCompare(b.answeredAt))
        .map((a) => {
          return {
            userId: a.userId,
            displayName: nameOf(a.userId),
            choiceId: a.choiceId,
            choiceIds: a.choiceIds,
            value: a.value,
            targetUserId: a.targetUserId,
            targetDisplayName: nameOf(a.targetUserId),
            text: a.text,
            entry: a.entry,
            role: a.role,
            answeredAt: a.answeredAt,
          };
        }),
      ...(audienceCount !== undefined ? { audienceCount } : {}),
    });
  });

  /**
   * 送られた枠を保存する形にする。既存の枠の ID と、選んだ人が登録済みかを確かめる（問題があれば 400 のレスポンス）。
   * 紐づけを解除した人は新しくは選べない（選んだ後に解除された人は、そのまま残せる）
   */
  const gameSlotsOf = async (
    c: Context,
    slots: NonNullable<GameRequest["slots"]>,
    existing: GameSlot[] = [],
  ): Promise<GameSlot[] | Response> => {
    const existingIds = new Set(existing.map((s) => s.slotId));
    if (slots.some((s) => s.slotId !== undefined && !existingIds.has(s.slotId))) {
      return fail(c, 400, "bad_request", "存在しない枠があります");
    }
    const userIds = [...new Set(slots.flatMap((s) => s.userIds))];
    const found = await repo.getUsers(userIds);
    if (found.length !== userIds.length) return fail(c, 400, "bad_request", "登録されていない人が選ばれています");
    const current = new Set(existing.flatMap((s) => s.userIds));
    if (found.some((u) => u.status !== "active" && !current.has(u.userId))) {
      return fail(c, 400, "bad_request", "紐づけを解除した人は選べません");
    }
    return slots.map((s) => ({ slotId: s.slotId ?? newId(), name: s.name, points: s.points, userIds: s.userIds }));
  };

  /** 送られた選択肢を保存する形にする。既存の選択肢を直すときは choiceId を付けて送る（無い ID は 400） */
  const gameChoicesOf = (
    c: Context,
    choices: NonNullable<GameRequest["choices"]>,
    existing: GameChoice[] = [],
  ): GameChoice[] | Response => {
    const existingIds = new Set(existing.map((ch) => ch.choiceId));
    if (choices.some((ch) => ch.choiceId !== undefined && !existingIds.has(ch.choiceId))) {
      return fail(c, 400, "bad_request", "存在しない選択肢があります");
    }
    return choices.map((ch) => ({
      choiceId: ch.choiceId ?? newId(),
      text: ch.text,
      points: ch.points,
      imageId: ch.imageId,
    }));
  };

  app.post("/admin/games", async (c) => {
    const body = await parseBody(c, gameRequestSchema);
    if (!body.ok) return body.response;
    const slots = await gameSlotsOf(c, body.data.slots ?? []);
    if (slots instanceof Response) return slots;
    const choices = gameChoicesOf(c, body.data.choices ?? []);
    if (choices instanceof Response) return choices;
    const timestamp = now().toISOString();
    const game: GameRecord = {
      gameId: newId(),
      format: body.data.format,
      name: body.data.name,
      description: body.data.description ?? "",
      imageId: body.data.imageId,
      // 答えは、書いたときだけ持つ（#481）
      answerText: body.data.answerText || undefined,
      answerImageId: body.data.answerImageId,
      status: "draft",
      slots,
      choices,
      ranks: sortRanks(body.data.ranks ?? []),
      correctNumber: body.data.correctNumber,
      // 正解を超えたらアウトは、するときだけ持つ
      overIsOut: body.data.overIsOut ? (true as const) : undefined,
      voterPoints: body.data.voterPoints ?? 0,
      majorityPoints: body.data.majorityPoints ?? 0,
      minorityPoints: body.data.minorityPoints ?? 0,
      responderPoints: body.data.responderPoints ?? 0,
      audiencePoints: body.data.audiencePoints ?? 0,
      // 全員を観客にしないときだけ持つ（無ければオン。#457）
      audienceAll: body.data.audienceAll === false ? (false as const) : undefined,
      keyword: body.data.keyword,
      // 別の正解が無ければ項目を持たない（直したときに空なら消すのとそろえる）
      keywordAliases: body.data.keywordAliases?.length ? body.data.keywordAliases : undefined,
      keywordMaxAttempts: body.data.keywordMaxAttempts,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const images = await attachImages(c, gameImageIds(game));
    if (images.response) return images.response;
    try {
      await repo.createGame(game);
    } catch (e) {
      await removeImages(images.attached);
      throw e;
    }
    return c.json({ game: toGameDto(game, [], imageUrlOf) }, 201);
  });

  // 開催中・確定済みでも直せる（ポイントは直した内容で数え直し、推移では確定した時刻のまま）。
  // クイズの選択肢を増やす・減らすのは、答えと食い違わないよう、下書きの間だけ（下書きに戻すと答えは消える。#452）
  app.put("/admin/games/:gameId", async (c) => {
    const body = await parseBody(c, gameRequestSchema);
    if (!body.ok) return body.response;
    const game = await repo.getGame(c.req.param("gameId"));
    if (!game) return fail(c, 404, "not_found");
    if (body.data.format !== game.format) return fail(c, 400, "bad_request", "ゲームの形式は変えられません");
    if (body.data.baseUpdatedAt !== undefined && body.data.baseUpdatedAt !== game.updatedAt) {
      return fail(c, 409, "invalid_state", GAME_CONFLICT_MESSAGE);
    }
    const slots = await gameSlotsOf(c, body.data.slots ?? [], game.slots);
    if (slots instanceof Response) return slots;
    const choices = gameChoicesOf(c, body.data.choices ?? [], game.choices);
    if (choices instanceof Response) return choices;
    const sentIds = new Set((body.data.choices ?? []).flatMap((ch) => (ch.choiceId ? [ch.choiceId] : [])));
    const structureChanged =
      choices.length !== game.choices.length || game.choices.some((ch) => !sentIds.has(ch.choiceId));
    const answers = hasGameAnswers(game) ? await repo.listGameAnswersByGame(game.gameId) : [];
    if (structureChanged && game.status !== "draft") {
      return fail(
        c,
        409,
        "invalid_state",
        "開催した後のゲームは、選択肢を増やしたり減らしたりできません。先に下書きに戻してください",
      );
    }
    // 全員を観客にするかは、開始した後は変えない（参加者の画面のボタンと、入る点数が途中で変わらないように。#457）
    if (game.status !== "draft" && (body.data.audienceAll !== false) !== isAudienceAll(game)) {
      return fail(
        c,
        409,
        "invalid_state",
        "開催中・終了したゲームでは、全員を観客にするかを変えられません。先に下書きに戻してください",
      );
    }
    // 開始した後のゲームから合言葉を外すと、誰も正解できなくなる（終了後なら入ったポイントが黙って消える）ので受け付けない。
    // 合言葉を変えるのはよい（今の合言葉で数え直す）
    if (game.status !== "draft" && game.keyword !== undefined && body.data.keyword === undefined) {
      return fail(c, 409, "invalid_state", "開催中・終了したゲームの合言葉は外せません。先に下書きに戻してください");
    }
    // 確定したゲームから、確定に要るもの（結果入力の枠、正解の数、点数の範囲）を全部外すと、
    // 入ったポイントが黙って消えるので受け付けない（確定できない形には直せない）。
    // 以前の版で既に外してあるゲームは、名前などを直せるようにそのまま通す
    if (
      game.status === "confirmed" &&
      !gameConfirmProblem(game) &&
      gameConfirmProblem({
        format: game.format,
        slots,
        ranks: body.data.ranks ?? [],
        correctNumber: body.data.correctNumber,
        responderId: game.responderId,
        verdict: game.verdict,
      })
    ) {
      return fail(
        c,
        409,
        "invalid_state",
        "終了したゲームの枠・正解の数・点数の範囲は、全部は外せません。先に下書きに戻してください",
      );
    }
    const changes = {
      name: body.data.name,
      description: body.data.description ?? "",
      imageId: body.data.imageId,
      answerText: body.data.answerText || undefined,
      answerImageId: body.data.answerImageId,
      slots,
      choices,
      ranks: sortRanks(body.data.ranks ?? []),
      correctNumber: body.data.correctNumber,
      // 正解を超えたらアウトは、するときだけ持つ
      overIsOut: body.data.overIsOut ? (true as const) : undefined,
      voterPoints: body.data.voterPoints ?? 0,
      majorityPoints: body.data.majorityPoints ?? 0,
      minorityPoints: body.data.minorityPoints ?? 0,
      responderPoints: body.data.responderPoints ?? 0,
      audiencePoints: body.data.audiencePoints ?? 0,
      // 全員を観客にしないときだけ持つ（無ければオン。#457）。開始した後は変えられないので、保存済みのまま
      // （この機能より前に判定したゲームは画面にオフと返すので、送られた値で設定を書き換えない）
      audienceAll:
        game.status !== "draft" ? game.audienceAll : body.data.audienceAll === false ? (false as const) : undefined,
      keyword: body.data.keyword,
      keywordAliases: body.data.keywordAliases ?? [],
      keywordMaxAttempts: body.data.keywordMaxAttempts,
    };
    const before = gameImageIds(game);
    const after = gameImageIds(changes);
    const images = await attachImages(c, after, before);
    if (images.response) return images.response;
    try {
      const updated = await repo.updateGame(game.gameId, changes, now().toISOString(), body.data.baseUpdatedAt);
      // 差し替えた・外した画像は、保存できてから消す
      await removeImages(before.filter((id) => !after.includes(id)));
      return c.json({ game: toGameDto(updated, answers, imageUrlOf, await roundIdOf(updated.gameId)) });
    } catch (e) {
      // 保存できなかったら、新しく移した画像を消す
      await removeImages(images.attached);
      if (e instanceof NotFoundError) return fail(c, 404, "not_found");
      if (e instanceof InvalidStateError) return fail(c, 409, "invalid_state", GAME_CONFLICT_MESSAGE);
      throw e;
    }
  });

  /**
   * 参加者の一覧（GSI）は結果整合なので、締め切りの直前の参加がまだ出ていないことがある。抽選を締め切るとき（開催中だけ）は、
   * 一度読んでから少し待ってもう一度読み、どちらかに出た人を合わせる（抽選は確定のときの順番を保存し、後から直らないため）。
   * 確定の時刻は 2 回目の読み取りの直前に決めるので、待っている間の参加も数える
   */
  const readLotteryEntrants = async (game: GameRecord) => {
    const read = async () => currentAnswers(game, await repo.listGameAnswersByGame(game.gameId)).filter((a) => a.entry);
    const first = await read();
    await settle();
    const at = now().toISOString();
    const entrants = [...first, ...(await read())].filter((a) => a.answeredAt <= at).map((a) => a.userId);
    return { at, entrants: [...new Set(entrants)] };
  };

  /**
   * 下書きに戻したゲームの答えと参加を消す（#452）。消せなかった・消し漏れた答えも、開始し直した後には数えない（currentAnswers）ので、
   * 失敗しても操作は成功のままにする
   */
  const clearAnswers = async (gameIds: string[], at: string) => {
    for (const gameId of gameIds) {
      await repo.clearGameAnswers(gameId, at).catch((e) => console.error("failed to clear game answers", e));
    }
  };

  /** 状態を変える。from は今の状態の前提（違えば 409） */
  const changeGameStatus = async (
    c: Context,
    game: GameRecord,
    to: GameRecord["status"],
    message: string,
    judgement?: ChallengeJudgement,
  ) => {
    try {
      // 抽選は確定するときに、確定までに参加した人の順番を無作為に決めて保存する（確定し直すと引き直す）
      const lottery = to === "confirmed" && game.format === "lottery" ? await readLotteryEntrants(game) : undefined;
      const at = lottery?.at ?? now().toISOString();
      const drawOrder = lottery ? await drawLottery(lottery.entrants) : undefined;
      const updated = await repo.changeGameStatus(game.gameId, game.status, to, at, drawOrder, judgement);
      if (to === "draft") await clearAnswers([updated.gameId], at);
      const answers = hasGameAnswers(updated) ? await repo.listGameAnswersByGame(updated.gameId) : [];
      return c.json({ game: toGameDto(updated, answers, imageUrlOf, await roundIdOf(updated.gameId)) });
    } catch (e) {
      if (e instanceof NotFoundError) return fail(c, 404, "not_found");
      if (e instanceof GameAlreadyOpenError) {
        return fail(c, 409, "invalid_state", "別のゲームが開催中です。終了するか下書きに戻してから開始してください");
      }
      if (e instanceof InvalidStateError) return fail(c, 409, "invalid_state", message);
      throw e;
    }
  };

  /** 開始中のラウンドがあれば、制限時間を過ぎていないかを確かめる（管理画面の一覧を読む前に） */
  const expireOpenRound = async () => {
    const state = await repo.getOpenState();
    if (state?.roundId) await expireRound(await repo.getRound(state.roundId));
  };

  /**
   * 一覧（GSI）は結果整合で、自動で切り替えた直後は前の状態のことがある。管理画面が読み直したときに前の問題のまま残らないよう、
   * 開催中のゲーム（ラウンドなら中の全問）とラウンドは、今の内容を読んで差し替える（#421）
   */
  const withLiveGames = async (entries: GameWithAnswers[]): Promise<GameWithAnswers[]> => {
    const state = await repo.getOpenState();
    const round = state?.roundId ? await repo.getRound(state.roundId) : undefined;
    const live = await Promise.all((round?.gameIds ?? state?.gameIds ?? []).map((id) => repo.getGame(id)));
    const byId = new Map(live.flatMap((g) => (g ? [[g.gameId, g] as const] : [])));
    return entries.map((e) => ({ ...e, game: byId.get(e.game.gameId) ?? e.game }));
  };
  const withLiveRound = async (rounds: RoundRecord[]): Promise<RoundRecord[]> => {
    const state = await repo.getOpenState();
    const round = state?.roundId ? await repo.getRound(state.roundId) : undefined;
    return round ? rounds.map((r) => (r.roundId === round.roundId ? round : r)) : rounds;
  };

  /** ゲームが入っているラウンド */
  const roundIdOf = async (gameId: string) => roundIdsByGame(await repo.listRounds()).get(gameId);

  /** 状態の操作。allowed は操作できる今の状態 */
  const gameAction =
    (
      to: GameRecord["status"],
      allowed: GameRecord["status"][],
      message: string,
      check?: (game: GameRecord) => string | undefined,
    ) =>
    async (c: Context) => {
      // 制限時間を過ぎたラウンドが残っていれば先に終える（開始が「ほかが開催中」で断られないように）
      if (to === "open") await expireOpenRound();
      const game = await repo.getGame(c.req.param("gameId") ?? "");
      if (!game) return fail(c, 404, "not_found");
      // ラウンドに入っているゲームは、ラウンドでまとめて開始・終了する
      if (await roundIdOf(game.gameId)) {
        return fail(c, 409, "invalid_state", "ラウンドに入っているゲームは、ラウンドで開始・終了してください");
      }
      if (!allowed.includes(game.status)) return fail(c, 409, "invalid_state", message);
      const problem = check?.(game);
      if (problem) return fail(c, 409, "invalid_state", problem);
      return changeGameStatus(c, game, to, message);
    };

  // 参加者が答えられないゲーム（選択肢が足りないクイズ・ドボン、合言葉の無い合言葉）は開始させない
  app.post(
    "/admin/games/:gameId/open",
    gameAction("open", ["draft"], "開催できるのは下書きのゲームだけです", gameStartProblem),
  );
  app.post("/admin/games/:gameId/stop", gameAction("draft", ["open"], "開催中のゲームではありません"));
  // 入るポイントが決まらないゲーム（枠の無い結果入力、正解の数か点数の範囲が無い数値予想）は確定させない
  app.post(
    "/admin/games/:gameId/confirm",
    gameAction("confirmed", ["open"], "開催中のゲームだけ終了できます", gameConfirmProblem),
  );
  app.post("/admin/games/:gameId/unconfirm", gameAction("draft", ["confirmed"], "終了していません"));

  // ---- 代表チャレンジ（#427） ----

  /** 代表チャレンジの回答者・判定を変え、直したゲームを返す */
  const challengeResponse = async (c: Context, message: string, change: () => Promise<GameRecord>) => {
    try {
      const updated = await change();
      const answers = await repo.listGameAnswersByGame(updated.gameId);
      return c.json({ game: toGameDto(updated, answers, imageUrlOf, await roundIdOf(updated.gameId)) });
    } catch (e) {
      if (e instanceof NotFoundError) return fail(c, 404, "not_found");
      if (e instanceof InvalidStateError) return fail(c, 409, "invalid_state", message);
      throw e;
    }
  };
  const NOT_CHALLENGE_MESSAGE = "代表チャレンジのゲームではありません";

  /** 今の登録者（紐づけを解除した人を除く）のうち、回答者でない人 */
  const audienceNow = async (responderId: string) =>
    (await repo.listUsers()).filter((u) => u.status === "active" && u.userId !== responderId).map((u) => u.userId);

  /**
   * 判定するときに保存する観客の一覧。全員を観客にしないゲーム、もう一覧があるゲームと、この機能より前に判定したゲーム
   * （判定を直しても、押した人だけを観客のまま数える）では無し（#457）
   */
  const audienceToSave = async (game: GameRecord, responderId: string) =>
    isAudienceAll(game) && game.audienceIds === undefined ? audienceNow(responderId) : undefined;
  const CHALLENGE_CHANGED_MESSAGE = "ゲームの状態が変わりました。画面を読み直してください";

  // 希望者の中から回答者を承認する。参加を締め切り、参加者に回答者の名前と問題を見せる
  app.post("/admin/games/:gameId/responder", async (c) => {
    const body = await parseBody(c, approveResponderRequestSchema);
    if (!body.ok) return body.response;
    const game = await repo.getGame(c.req.param("gameId"));
    if (!game) return fail(c, 404, "not_found");
    if (game.format !== "challenge") return fail(c, 400, "bad_request", NOT_CHALLENGE_MESSAGE);
    const { userId } = body.data;
    const [saved, user] = await Promise.all([
      repo.getGameAnswer(userId, game.gameId, { consistent: true }),
      repo.getUser(userId),
    ]);
    if (currentAnswer(game, saved)?.role !== "responder" || user?.status !== "active") {
      return fail(c, 409, "invalid_state", "その人は、今は回答者を希望していません");
    }
    return challengeResponse(c, CHALLENGE_CHANGED_MESSAGE, () =>
      repo.setResponder(game.gameId, undefined, userId, now().toISOString()),
    );
  });

  // 判定の前に承認を取り消し、募集に戻す（参加はそのまま残る）
  app.delete("/admin/games/:gameId/responder", async (c) => {
    const body = await parseBody(c, approveResponderRequestSchema);
    if (!body.ok) return body.response;
    const game = await repo.getGame(c.req.param("gameId"));
    if (!game) return fail(c, 404, "not_found");
    if (game.format !== "challenge") return fail(c, 400, "bad_request", NOT_CHALLENGE_MESSAGE);
    if (game.responderId === undefined) return fail(c, 409, "invalid_state", "回答者が決まっていません");
    // ラウンドの中では、判定しても次へ進むまで開催中のまま。承認だけを取り消すと、誰の判定か分からなくなる（#441）
    if (game.verdict !== undefined) {
      return fail(c, 409, "invalid_state", "判定した後は、承認を取り消せません（判定は直せます）");
    }
    // 古い画面から、ほかの幹事が承認し直した別の人の承認を消さないように（#429）
    if (game.responderId !== body.data.userId) return fail(c, 409, "invalid_state", CHALLENGE_CHANGED_MESSAGE);
    return challengeResponse(c, CHALLENGE_CHANGED_MESSAGE, () =>
      repo.setResponder(game.gameId, body.data.userId, undefined, now().toISOString()),
    );
  });

  // 正解・不正解を判定して終了する。終了した後なら判定だけを直す（終了した時刻は変えない）。
  // ラウンドの中では判定だけを付け、「次の問題へ」かラウンドの「終了」でゲームを終了する（#441）
  app.post("/admin/games/:gameId/judge", async (c) => {
    const body = await parseBody(c, judgeChallengeRequestSchema);
    if (!body.ok) return body.response;
    const game = await repo.getGame(c.req.param("gameId"));
    if (!game) return fail(c, 404, "not_found");
    if (game.format !== "challenge") return fail(c, 400, "bad_request", NOT_CHALLENGE_MESSAGE);
    const { verdict, responderId, currentVerdict } = body.data;
    if (game.status === "draft" || game.responderId === undefined) {
      return fail(c, 409, "invalid_state", "回答者を承認してから判定してください");
    }
    // 画面が見ている回答者・判定と違えば断る（確認に出ていた人と違う人に点数が入らないように。#429）
    if (game.responderId !== responderId || (game.verdict ?? null) !== currentVerdict) {
      return fail(c, 409, "invalid_state", CHALLENGE_CHANGED_MESSAGE);
    }
    // 全員を観客にするゲームは、最初に判定したときの登録者（回答者を除く）を観客として保存する（#457）
    const audienceIds = await audienceToSave(game, responderId);
    if (currentVerdict !== null || (await roundIdOf(game.gameId))) {
      const from = { responderId, verdict: currentVerdict ?? undefined };
      return challengeResponse(c, CHALLENGE_CHANGED_MESSAGE, () =>
        repo.setVerdict(game.gameId, from, verdict, now().toISOString(), audienceIds),
      );
    }
    return changeGameStatus(c, game, "confirmed", CHALLENGE_CHANGED_MESSAGE, {
      verdict,
      responderId,
      ...(audienceIds ? { audienceIds } : {}),
    });
  });

  app.delete("/admin/games/:gameId", async (c) => {
    const game = await repo.getGame(c.req.param("gameId"));
    if (!game) return fail(c, 404, "not_found");
    // 開始中のラウンドのゲームは消さない（1 問ずつ出すラウンドは、開始中でも下書き・終了のゲームがある。
    // 消すとラウンドを進められず、終了することも下書きに戻すこともできなくなる）
    const inOpenRound = (await repo.listRounds()).some((r) => r.status === "open" && r.gameIds.includes(game.gameId));
    if (inOpenRound) {
      return fail(
        c,
        409,
        "invalid_state",
        "開始中のラウンドに入っているゲームは、ラウンドを終了するか下書きに戻してから削除してください",
      );
    }
    try {
      await repo.deleteGame(game.gameId);
      await removeImages(gameImageIds(game));
      // 入っていたラウンドからも外す（下書きでないラウンドは出し入れできないので、直接書き換える）
      const round = (await repo.listRounds()).find((r) => r.gameIds.includes(game.gameId));
      if (round) await removeFromRound(round, game.gameId);
      return c.json({});
    } catch (e) {
      if (e instanceof NotFoundError) return fail(c, 404, "not_found");
      if (e instanceof InvalidStateError) {
        return fail(c, 409, "invalid_state", "開催中のゲームは、開催をやめてから削除してください");
      }
      throw e;
    }
  });

  // ---- ラウンド（複数のゲームをまとめて開始・終了する） ----

  /** 入っていたラウンドからゲームを外す */
  const removeFromRound = (round: RoundRecord, gameId: string) =>
    repo.updateRound(round.roundId, { gameIds: round.gameIds.filter((id) => id !== gameId) }, now().toISOString(), {
      anyStatus: true,
    });

  /**
   * ラウンドに入れるゲームを確かめる（あるか・下書きか・ほかのラウンドに入っていないか）。問題があれば 400/409 のレスポンス
   */
  const checkRoundGames = async (c: Context, gameIds: string[], roundId?: string) => {
    const [games, rounds] = await Promise.all([repo.listGames(), repo.listRounds()]);
    const byId = new Map(games.map((g) => [g.gameId, g]));
    const current = rounds.find((r) => r.roundId === roundId);
    for (const id of gameIds) {
      const game = byId.get(id);
      if (!game) return fail(c, 400, "bad_request", "ゲームがありません");
      const other = rounds.find((r) => r.roundId !== roundId && r.gameIds.includes(id));
      if (other)
        return fail(c, 409, "invalid_state", `「${game.name}」は、ほかのラウンド（${other.name}）に入っています`);
      // 新しく入れるゲームは下書きだけ（開催中・終了済みの 1 問を入れると、ラウンドの状態と合わなくなる）
      if (!current?.gameIds.includes(id) && game.status !== "draft") {
        return fail(c, 409, "invalid_state", `「${game.name}」は下書きでないので、ラウンドに入れられません`);
      }
    }
    return undefined;
  };

  /** 代表チャレンジの入ったラウンドを、入れられない出し方・制限時間にしようとしていれば、409 のレスポンス（#441） */
  const checkRoundChallenge = async (c: Context, round: Pick<RoundRecord, "gameIds" | "mode" | "timeLimitSeconds">) => {
    if (allowsChallengeInRound(round)) return undefined;
    const games = await Promise.all(round.gameIds.map((id) => repo.getGame(id)));
    const challenge = games.find((g) => g?.format === "challenge");
    return (
      challenge &&
      fail(
        c,
        409,
        "invalid_state",
        `「${challenge.name}」は代表チャレンジなので、「1 問ずつ出す」で制限時間の無いラウンドにだけ入れられます`,
      )
    );
  };

  app.get("/admin/rounds", async (c) => {
    await expireOpenRound();
    const rounds = await withLiveRound(await repo.listRounds());
    return c.json({ rounds: rounds.map(toRoundDto) } satisfies RoundsResponse);
  });

  app.post("/admin/rounds", async (c) => {
    const body = await parseBody(c, roundRequestSchema);
    if (!body.ok) return body.response;
    const { gameIds, mode, timeLimitSeconds } = body.data;
    const problem =
      (await checkRoundGames(c, gameIds)) ??
      (await checkRoundChallenge(c, { gameIds, mode, timeLimitSeconds: timeLimitSeconds ?? undefined }));
    if (problem) return problem;
    const rounds = await repo.listRounds();
    const at = now().toISOString();
    const round: RoundRecord = {
      roundId: newId(),
      name: body.data.name,
      gameIds: body.data.gameIds,
      status: "draft",
      // 後ろに足す
      position: Math.max(0, ...rounds.map((r) => r.position + 1)),
      createdAt: at,
      updatedAt: at,
      ...(body.data.mode === "sequential" ? { mode: "sequential" as const } : {}),
      ...(body.data.timeLimitSeconds ? { timeLimitSeconds: body.data.timeLimitSeconds } : {}),
      ...(body.data.revealSeconds ? { revealSeconds: body.data.revealSeconds } : {}),
    };
    await repo.createRound(round);
    return c.json({ round: toRoundDto(round) } satisfies RoundResponse, 201);
  });

  app.put("/admin/rounds/order", async (c) => {
    const body = await parseBody(c, roundOrderRequestSchema);
    if (!body.ok) return body.response;
    const rounds = await repo.listRounds();
    const ids = body.data.roundIds;
    if (
      ids.length !== rounds.length ||
      new Set(ids).size !== ids.length ||
      !rounds.every((r) => ids.includes(r.roundId))
    ) {
      return fail(c, 400, "bad_request", "すべてのラウンドを 1 回ずつ並べてください");
    }
    const at = now().toISOString();
    for (const [position, roundId] of ids.entries()) {
      const round = rounds.find((r) => r.roundId === roundId)!;
      if (round.position !== position) await repo.updateRound(roundId, { position }, at);
    }
    return c.json({ rounds: (await repo.listRounds()).map(toRoundDto) } satisfies RoundsResponse);
  });

  app.put("/admin/rounds/:roundId", async (c) => {
    const body = await parseBody(c, roundRequestSchema);
    if (!body.ok) return body.response;
    const round = await repo.getRound(c.req.param("roundId"));
    if (!round) return fail(c, 404, "not_found");
    const sameGames = JSON.stringify(round.gameIds) === JSON.stringify(body.data.gameIds);
    // 出し方は、省くか今と同じなら変えない
    const mode = body.data.mode !== undefined && body.data.mode !== (round.mode ?? "all") ? body.data.mode : undefined;
    if (mode !== undefined && round.status !== "draft") {
      return fail(c, 409, "invalid_state", "開始中・終了済みのラウンドは、出し方を変えられません（名前は直せます）");
    }
    // 制限時間は、省くか今と同じなら変えない。開始中に直すときは、開始（1 問ずつ出すなら今の問題を出した）時刻から数えてまだ過ぎていない時間だけ
    const limit = body.data.timeLimitSeconds;
    const timeLimitSeconds = limit !== undefined && limit !== (round.timeLimitSeconds ?? null) ? limit : undefined;
    // 答えを出す時間（#482）は、省くか今と同じなら変えない。0 は無し（null）として保存する。開始中でも直せ、答えを出している最中なら今の待ち時間もすぐ変わる
    const reveal = body.data.revealSeconds === 0 ? null : body.data.revealSeconds;
    const revealSeconds = reveal !== undefined && reveal !== (round.revealSeconds ?? null) ? reveal : undefined;
    if (timeLimitSeconds && round.status === "open") {
      const expired = await expireRound(round);
      if (expired) return fail(c, 409, "invalid_state", ROUND_TIME_UP_MESSAGE[expired]);
      const endsAt = roundEndsAt({ ...round, timeLimitSeconds });
      if (endsAt && endsAt <= now().toISOString()) {
        const from = round.mode === "sequential" ? "今の問題を出してから" : "開始から";
        return fail(c, 409, "invalid_state", `${from}もう過ぎている時間です。もっと長い制限時間にしてください`);
      }
    }
    if (!sameGames) {
      if (round.status !== "draft") {
        return fail(
          c,
          409,
          "invalid_state",
          "開始中・終了済みのラウンドは、ゲームを出し入れできません（名前は直せます）",
        );
      }
      const problem = await checkRoundGames(c, body.data.gameIds, round.roundId);
      if (problem) return problem;
    }
    const challengeProblem = await checkRoundChallenge(c, {
      gameIds: body.data.gameIds,
      mode: mode ?? round.mode,
      timeLimitSeconds: (timeLimitSeconds === undefined ? round.timeLimitSeconds : timeLimitSeconds) ?? undefined,
    });
    if (challengeProblem) return challengeProblem;
    try {
      const updated = await repo.updateRound(
        round.roundId,
        {
          name: body.data.name,
          ...(sameGames ? {} : { gameIds: body.data.gameIds }),
          ...(mode !== undefined ? { mode } : {}),
          ...(timeLimitSeconds !== undefined ? { timeLimitSeconds } : {}),
          ...(revealSeconds !== undefined ? { revealSeconds } : {}),
        },
        now().toISOString(),
      );
      // 開始中に制限時間を付けた・変えたら、新しい時間で見張りを始める（前の見張りは、時間が違うことに気づいて止まる。#443）
      if (timeLimitSeconds) await startRoundTimer(updated);
      return c.json({ round: toRoundDto(updated) } satisfies RoundResponse);
    } catch (e) {
      if (e instanceof NotFoundError) return fail(c, 404, "not_found");
      if (e instanceof InvalidStateError) return fail(c, 409, "invalid_state", "ラウンドの状態が変わりました");
      throw e;
    }
  });

  app.delete("/admin/rounds/:roundId", async (c) => {
    try {
      // ラウンドだけを消す（中のゲームは残り、1 問ずつ開始・終了できるようになる）
      await repo.deleteRound(c.req.param("roundId"));
      return c.json({});
    } catch (e) {
      if (e instanceof NotFoundError) return fail(c, 404, "not_found");
      if (e instanceof InvalidStateError)
        return fail(c, 409, "invalid_state", "開始中のラウンドは、終了するか下書きに戻してから削除してください");
      throw e;
    }
  });

  /** 終了するゲームの中の抽選の順番を決める。終了までに参加した人を少し待って 2 回読む（待つのは 1 回だけ）。at は終了の時刻 */
  const drawLotteries = async (ending: GameRecord[]) => {
    const lotteries = ending.filter((g) => g.format === "lottery");
    const entryOf = async (g: GameRecord) =>
      currentAnswers(g, await repo.listGameAnswersByGame(g.gameId)).filter((a) => a.entry);
    const first = await Promise.all(lotteries.map(entryOf));
    if (lotteries.length > 0) await settle();
    const at = now().toISOString();
    const second = await Promise.all(lotteries.map(entryOf));
    const drawOrders: Record<string, string[]> = {};
    for (const [i, game] of lotteries.entries()) {
      const entrants = [...first[i]!, ...second[i]!].filter((a) => a.answeredAt <= at).map((a) => a.userId);
      drawOrders[game.gameId] = await drawLottery([...new Set(entrants)]);
    }
    return { at, drawOrders };
  };

  /** ラウンドと中のゲームの状態をまとめて変える */
  const roundAction =
    (to: GameRecord["status"], allowed: GameRecord["status"][], message: string) => async (c: Context) => {
      const round = await repo.getRound(c.req.param("roundId") ?? "");
      if (!round) return fail(c, 404, "not_found");
      // 制限時間を過ぎていれば、押した操作の前に終了する・次の問題に切り替える。開始では、ほかの時間切れのラウンドも先に進める
      const expired = await expireRound(round);
      if (expired) return fail(c, 409, "invalid_state", ROUND_TIME_UP_MESSAGE[expired]);
      if (to === "open") await expireOpenRound();
      if (!allowed.includes(round.status)) return fail(c, 409, "invalid_state", message);
      const games = (await Promise.all(round.gameIds.map((id) => repo.getGame(id)))).filter(
        (g): g is GameRecord => g !== undefined,
      );
      // 1 問ずつ出すラウンドを下書きに戻すのは、中が空になっていても通す（開催中の印を残さないように）
      if (round.mode === "sequential" && round.status === "open" && to === "draft") {
        const body = await parseBody(c, stopRoundRequestSchema);
        if (!body.ok) return body.response;
        return sequentialStep(c, round, games, "draft", body.data?.currentGameId);
      }
      if (round.gameIds.length === 0) return fail(c, 409, "invalid_state", "ラウンドにゲームが入っていません");
      // 代表チャレンジの追加と、出し方・制限時間の変更が同時に保存されると、入れられないラウンドに入っていることがある（#441）
      if (to === "open") {
        const problem = await checkRoundChallenge(c, round);
        if (problem) return problem;
      }
      // 1 問ずつ出すラウンドは、開始・終了で 1 問ずつ進める。終了したラウンドを下書きに戻すときは、終了した問題だけを戻す
      // （#421 より前の版で制限時間で終わったラウンドには、出していない問題が下書きのまま残っている）
      if (round.mode === "sequential" && to !== "draft") return sequentialStep(c, round, games, to);
      // 途中で終えたラウンド（#450）にも下書きの問題が残るので、まとめて出すラウンドも同じにする
      if (round.status === "confirmed") return sequentialStep(c, round, games, "draft");
      // 開始・終了できない問題があれば、まとめて知らせる
      const check = to === "open" ? gameStartProblem : to === "confirmed" ? gameConfirmProblem : undefined;
      if (check) {
        const problems = games.flatMap((g) => {
          const problem = check(g);
          return problem ? [`「${g.name}」: ${problem}`] : [];
        });
        if (problems.length > 0) return fail(c, 409, "invalid_state", problems.join("\n"));
      }
      try {
        const { at, drawOrders } = await drawLotteries(to === "confirmed" ? games : []);
        const updated = await repo.changeRoundStatus(round, round.status, to, at, drawOrders);
        if (to === "draft") await clearAnswers(round.gameIds, at);
        if (to === "open") await startRoundTimer(updated);
        return c.json({ round: toRoundDto(updated) } satisfies RoundResponse);
      } catch (e) {
        if (e instanceof NotFoundError) return fail(c, 404, "not_found");
        if (e instanceof GameAlreadyOpenError) {
          return fail(
            c,
            409,
            "invalid_state",
            "ほかのゲームかラウンドが開催中です。終了するか下書きに戻してから開始してください",
          );
        }
        if (e instanceof InvalidStateError) return fail(c, 409, "invalid_state", message);
        throw e;
      }
    };

  /**
   * 1 問ずつ出すラウンドを 1 歩進める。to は押した操作（open: 開始、next: 今の問題を終了して次の問題を開始（問題の間なら開始だけ）、confirmed: 最後の問題とラウンドの終了、draft: 下書きに戻す）。
   * 下書きに戻すと、終了した問題のポイントも消える（#417）。問題と問題の間（前の版で問題だけを下書きに戻した状態）からも、次の問題へと下書きに戻すことはできる
   */
  const sequentialStep = async (
    c: Context,
    round: RoundRecord,
    games: GameRecord[],
    to: GameRecord["status"] | "next",
    expectedCurrent?: string | null,
  ) => {
    const { current, next } = roundProgress(games);
    const confirmed = games.filter((g) => g.status === "confirmed");
    let step: RoundStep;
    let at = now().toISOString();
    if (to === "open") {
      const first = games[0]!;
      const problem = gameStartProblem(first);
      if (problem) return fail(c, 409, "invalid_state", `「${first.name}」: ${problem}`);
      step = {
        round: { from: "draft", to: "open" },
        games: [{ gameId: first.gameId, from: "draft", to: "open" }],
        marker: { kind: "put", gameIds: [first.gameId] },
      };
    } else if (to === "next") {
      // 画面が見ていた問題と今の問題が違えば（ほかの端末で先に進めたなど）、出したばかりの問題を終えないよう断る
      if ((current?.gameId ?? null) !== expectedCurrent) {
        return fail(c, 409, "invalid_state", "ラウンドの状態が変わりました。画面を読み直してください");
      }
      if (!next) {
        return fail(c, 409, "invalid_state", "次に出す問題がありません（最後の問題は「終了」で終わります）");
      }
      // 今の問題を終了できない・次の問題を開始できないときは、どちらの理由も知らせる
      const problems = [
        ...(current ? [[current, gameConfirmProblem(current)] as const] : []),
        [next, gameStartProblem(next)] as const,
      ].flatMap(([g, p]) => (p ? [`「${g.name}」: ${p}`] : []));
      if (problems.length > 0) return fail(c, 409, "invalid_state", problems.join("\n"));
      // 問題を出しているなら、その問題の終了と次の問題の開始を 1 回で行う（抽選は終了と同じく順番を決める）
      const lottery = current?.format === "lottery" ? await readLotteryEntrants(current) : undefined;
      if (lottery) at = lottery.at;
      const drawOrder = lottery ? await drawLottery(lottery.entrants) : undefined;
      step = {
        games: [
          ...(current ? [{ gameId: current.gameId, from: "open" as const, to: "confirmed" as const, drawOrder }] : []),
          { gameId: next.gameId, from: "draft", to: "open" },
        ],
        marker: { kind: "set", gameIds: [next.gameId], expect: current ? [current.gameId] : [] },
      };
    } else if (to === "confirmed") {
      if (!current) return fail(c, 409, "invalid_state", "出している問題がありません");
      // 終了はラウンドを終える操作。最後の問題でなければ「次の問題へ」で進める
      if (next) return fail(c, 409, "invalid_state", "最後の問題になるまでは「次の問題へ」で進めてください");
      const problem = gameConfirmProblem(current);
      if (problem) return fail(c, 409, "invalid_state", `「${current.name}」: ${problem}`);
      // 抽選は、1 問だけのときと同じく、締め切りの直前の参加も数えて順番を決める
      const lottery = current.format === "lottery" ? await readLotteryEntrants(current) : undefined;
      if (lottery) at = lottery.at;
      const drawOrder = lottery ? await drawLottery(lottery.entrants) : undefined;
      // 最後の問題（ほかに下書きが無い）なので、ラウンドも終了にして印を消す
      step = {
        round: { from: "open", to: "confirmed" },
        games: [{ gameId: current.gameId, from: "open", to: "confirmed", drawOrder }],
        marker: { kind: "delete", expect: [current.gameId] },
      };
    } else if (round.status === "confirmed") {
      // 終了したラウンドを下書きに戻す。開催中の印は無いので触れない
      step = {
        round: { from: "confirmed", to: "draft" },
        games: confirmed.map((g) => ({ gameId: g.gameId, from: "confirmed" as const, to: "draft" as const })),
        marker: { kind: "keep" },
      };
    } else {
      // 画面が見ていた問題と今の問題が違えば、知らせていないポイントを消さないよう断る（#420）
      if (expectedCurrent !== undefined && (current?.gameId ?? null) !== expectedCurrent) {
        return fail(c, 409, "invalid_state", "ラウンドの状態が変わりました。画面を読み直してください");
      }
      step = {
        round: { from: "open", to: "draft" },
        games: [
          ...confirmed.map((g) => ({ gameId: g.gameId, from: "confirmed" as const, to: "draft" as const })),
          ...(current ? [{ gameId: current.gameId, from: "open" as const, to: "draft" as const }] : []),
        ],
        marker: { kind: "delete", expect: current ? [current.gameId] : [] },
      };
    }
    return saveRoundStep(c, round, step, at);
  };

  /** 1 歩分の変更を保存し、保存したラウンドを返す。読んだときから変わっていれば断る */
  const saveRoundStep = async (c: Context, round: RoundRecord, step: RoundStep, at: string) => {
    try {
      const updated = await repo.stepRound(round, step, at);
      await clearAnswers(
        step.games.filter((g) => g.to === "draft").map((g) => g.gameId),
        at,
      );
      if (step.round?.to === "open") await startRoundTimer(updated);
      return c.json({ round: toRoundDto(updated) } satisfies RoundResponse);
    } catch (e) {
      if (e instanceof NotFoundError) return fail(c, 404, "not_found");
      if (e instanceof GameAlreadyOpenError) {
        return fail(
          c,
          409,
          "invalid_state",
          "ほかのゲームかラウンドが開催中です。終了するか下書きに戻してから開始してください",
        );
      }
      if (e instanceof InvalidStateError) {
        return fail(c, 409, "invalid_state", "ラウンドの状態が変わりました。画面を読み直してください");
      }
      throw e;
    }
  };

  app.post("/admin/rounds/:roundId/next", async (c) => {
    const body = await parseBody(c, nextQuestionRequestSchema);
    if (!body.ok) return body.response;
    const round = await repo.getRound(c.req.param("roundId") ?? "");
    if (!round) return fail(c, 404, "not_found");
    // 制限時間を過ぎていれば、自動の切り替えの 1 問分だけ進める（押した分と合わせて 2 問進めない。#421）
    const expired = await expireRound(round);
    if (expired) return fail(c, 409, "invalid_state", ROUND_TIME_UP_MESSAGE[expired]);
    if (round.mode !== "sequential" || round.status !== "open") {
      return fail(c, 409, "invalid_state", "次の問題を開始できるのは、1 問ずつ出す開始中のラウンドだけです");
    }
    const games = (await Promise.all(round.gameIds.map((id) => repo.getGame(id)))).filter(
      (g): g is GameRecord => g !== undefined,
    );
    return sequentialStep(c, round, games, "next", body.data.currentGameId);
  });

  // 途中で終える（「ここで終了」。#450）。終了した問題のポイントを残し、出している問題は今の答えで終了する。
  // 終了できない問題はポイント無しで下書きに戻し、まだ出していない問題は下書きのまま残す
  app.post("/admin/rounds/:roundId/finish", async (c) => {
    const body = await parseBody(c, finishRoundRequestSchema);
    if (!body.ok) return body.response;
    const round = await repo.getRound(c.req.param("roundId") ?? "");
    if (!round) return fail(c, 404, "not_found");
    const expired = await expireRound(round);
    if (expired) return fail(c, 409, "invalid_state", ROUND_TIME_UP_MESSAGE[expired]);
    if (round.status !== "open") return fail(c, 409, "invalid_state", "開始中のラウンドだけ終了できます");
    const games = (await Promise.all(round.gameIds.map((id) => repo.getGame(id)))).filter(
      (g): g is GameRecord => g !== undefined,
    );
    const current = games.filter((g) => g.status === "open").map((g) => g.gameId);
    if (round.mode === "sequential" && (current[0] ?? null) !== body.data.currentGameId) {
      return fail(c, 409, "invalid_state", "ラウンドの状態が変わりました。画面を読み直してください");
    }
    const { done, ends, drops } = roundFinish(games);
    if (done.length + ends.length === 0) {
      return fail(c, 409, "invalid_state", "終了できる問題がありません。やめるときは「下書きに戻す」を使ってください");
    }
    const { at, drawOrders } = await drawLotteries(ends);
    return saveRoundStep(
      c,
      round,
      {
        round: { from: "open", to: "confirmed" },
        games: [
          ...ends.map((g) => ({
            gameId: g.gameId,
            from: "open" as const,
            to: "confirmed" as const,
            drawOrder: drawOrders[g.gameId],
          })),
          ...drops.map((g) => ({ gameId: g.gameId, from: "open" as const, to: "draft" as const })),
        ],
        marker: { kind: "delete", expect: current },
      },
      at,
    );
  });

  app.post("/admin/rounds/:roundId/open", roundAction("open", ["draft"], "開始できるのは下書きのラウンドだけです"));
  app.post("/admin/rounds/:roundId/stop", roundAction("draft", ["open"], "開始中のラウンドではありません"));
  app.post("/admin/rounds/:roundId/confirm", roundAction("confirmed", ["open"], "開始中のラウンドだけ終了できます"));
  app.post("/admin/rounds/:roundId/unconfirm", roundAction("draft", ["confirmed"], "終了していません"));
}

/** ゲームごとの、入っているラウンド */
function roundIdsByGame(rounds: RoundRecord[]): Map<string, string> {
  return new Map(rounds.flatMap((r) => r.gameIds.map((id) => [id, r.roundId] as const)));
}
