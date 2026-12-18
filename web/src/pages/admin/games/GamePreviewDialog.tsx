import {
  type CurrentGameDto,
  type GameAnswerResponse,
  type GameDto,
  gameBannerText,
  keywordAttemptsLeft,
  matchesKeyword,
  type UserDto,
} from "@partally/shared";

import { useCallback, useMemo, useState } from "react";
import { GameReveals } from "../../../components/GameReveals";
import { type GameAnswerBody, GameView } from "../../../components/GameView";
import { Modal } from "../../../components/Modal";
import { useLang, useT } from "../../../i18n";

/** 参加者の画面で見せる形（参加者に返す内容と同じく、点数・正解・合言葉は含めない） */
function toPreviewGame(game: GameDto): CurrentGameDto {
  return {
    gameId: game.gameId,
    format: game.format,
    name: game.name,
    // 代表チャレンジの問題は、回答者が決まるまで見せない
    description: game.format === "challenge" ? "" : game.description,
    imageUrl: game.format === "challenge" ? undefined : game.imageUrl,
    choices: game.choices.map(({ choiceId, text, imageUrl }) => ({ choiceId, text, imageUrl })),
    myKeywordCorrect: game.format === "keyword" ? false : undefined,
    myKeywordAttemptsLeft: game.format === "keyword" ? keywordAttemptsLeft(game.keywordMaxAttempts, 0) : undefined,
    myEntry: game.format === "lottery" ? false : undefined,
    ...(game.format === "challenge" ? { audienceAll: game.audienceAll } : {}),
  };
}

/** 合言葉を送った後。正解なら正解に、不正解なら残りの回数を 1 減らす（API と同じく、正解した後は変えない） */
function keywordAnswered(current: CurrentGameDto, correct: boolean): CurrentGameDto {
  if (current.myKeywordCorrect) return current;
  if (correct) return { ...current, myKeywordCorrect: true };
  const left = current.myKeywordAttemptsLeft;
  return left === undefined ? current : { ...current, myKeywordAttemptsLeft: Math.max(0, left - 1) };
}

/**
 * 参加者の画面のプレビュー。スマホの大きさの枠に、お知らせとゲームの画面を出す（参加者の画面と同じ部品）。
 * 答えはこの画面の中だけで試せて、保存しない。投票の候補は登録済みの参加者から出す
 */
export function GamePreviewDialog(props: { game: GameDto; members: UserDto[]; onClose: () => void }) {
  const { game } = props;
  const lang = useLang();
  const t = useT();
  const [current, setCurrent] = useState(() => toPreviewGame(game));
  /** 「答える前に戻す」で入力中の内容も消すよう、画面を作り直す印 */
  const [resetKey, setResetKey] = useState(0);
  // 終わった後の答えを見ているか（答えを入れたゲームだけ。#481）
  const [ended, setEnded] = useState(false);
  const hasAnswer = Boolean(game.answerText || game.answerImageUrl);
  const banner = gameBannerText(current, lang);
  const candidates = useMemo(
    () =>
      props.members
        .filter((u) => u.status === "active")
        .map((u) => ({ userId: u.userId, displayName: u.displayName }))
        .sort((a, b) => a.displayName.localeCompare(b.displayName, "ja")),
    [props.members],
  );
  const loadCandidates = useCallback(async () => candidates, [candidates]);
  const noop = useCallback(() => {}, []);

  // 送らずに、参加者の画面が答えた後どう変わるかだけ見せる
  async function onAnswer(body: GameAnswerBody): Promise<GameAnswerResponse> {
    const correct = "text" in body ? matchesKeyword(game, body.text) : undefined;
    const next: CurrentGameDto =
      "choiceId" in body
        ? { ...current, myChoiceId: body.choiceId }
        : "choiceIds" in body
          ? { ...current, myChoiceIds: body.choiceIds }
          : "value" in body
            ? { ...current, myValue: body.value }
            : "targetUserId" in body
              ? { ...current, myTargetUserId: body.targetUserId }
              : "entry" in body
                ? { ...current, myEntry: true }
                : "role" in body
                  ? { ...current, myRole: body.role === "none" ? undefined : body.role }
                  : keywordAnswered(current, correct === true);
    setCurrent(next);
    return { game: next, correct };
  }

  return (
    <Modal className="dialog game-preview-dialog" label={t("プレビュー", "Preview")} onClose={props.onClose}>
      <div className="card">
        <h2>{t("プレビュー", "Preview")}</h2>
        <p className="muted small">
          {t(
            "開催したときの参加者のスマホの画面です。答えはここで試せますが、保存はしません。",
            "This is what participants see on their phones when the game is live. You can try answering here; nothing is saved.",
          )}
          {game.status === "draft" &&
            t("下書きのうちは、参加者には見えません。", " Participants can’t see it while it’s a draft.")}
        </p>
        <div className="game-preview-phone">
          <div className="participant game-preview-screen">
            <main className="page">
              <div className="quiz-banner" aria-hidden="true">
                <strong>{banner.title}</strong>
                <span className="quiz-banner-sub">{banner.note}</span>
              </div>
              {ended ? (
                <GameReveals
                  reveals={[
                    {
                      gameId: game.gameId,
                      name: game.name,
                      answerText: game.answerText || undefined,
                      answerImageUrl: game.answerImageUrl,
                    },
                  ]}
                />
              ) : (
                <GameView
                  key={resetKey}
                  game={current}
                  onAnswer={onAnswer}
                  loadCandidates={loadCandidates}
                  onClosed={noop}
                />
              )}
            </main>
          </div>
        </div>
        <div className="buttons">
          {hasAnswer && (
            <button type="button" onClick={() => setEnded((v) => !v)}>
              {ended
                ? t("問題に戻る", "Back to the question")
                : t("終わった後の答えを見る", "See the answer after it ends")}
            </button>
          )}
          {!ended && game.format === "challenge" && !current.responder && (
            <button
              type="button"
              onClick={() =>
                setCurrent((prev) => ({
                  ...prev,
                  // 全員を観客にするゲームでは、押していなくても観客（#457）
                  myRole: prev.myRole ?? (game.audienceAll ? "audience" : undefined),
                  description: game.description,
                  imageUrl: game.imageUrl,
                  responder: {
                    displayName: candidates[0]?.displayName ?? t("山田", "Alex"),
                    me: prev.myRole === "responder",
                  },
                }))
              }
            >
              {t("回答者が決まった後を見る", "See after the responder is chosen")}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setCurrent(toPreviewGame(game));
              setResetKey((k) => k + 1);
            }}
          >
            {t("答える前に戻す", "Reset answers")}
          </button>
          <button type="button" onClick={props.onClose}>
            {t("閉じる", "Close")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
