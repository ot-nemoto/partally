import type { ChallengeVerdict, GameAnswersResponse, GameDto, GameResponse } from "@partally/shared";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../../../api";
import { confirmDialog } from "../../../components/ConfirmDialog";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { people, pts, tr, useNames, useT } from "../../../i18n";

/** 開催中に参加した人を読み直す間隔（参加者の画面の確認と同じくらい） */
const REFRESH_MS = 3_000;

/**
 * 代表チャレンジのカードの中身（#427）。募集中は回答者の希望者を押した順に出して 1 人を承認し、
 * 承認した後は「正解」「不正解」で判定して終了する。終了した後は判定を直せる。
 * ラウンドの中（#441）では、判定してもゲームは終わらず、「次の問題へ」かラウンドの「終了」までの間も判定を直せる。
 * 参加した人は開催中だけ自動で読み直す（幹事が画面を読み込み直さなくても希望者が並び、承認した後に 1 度読めなくても判定できるように。#429）
 */
export function ChallengePanel(props: {
  game: GameDto;
  busy: boolean;
  run: (action: () => Promise<GameResponse>) => Promise<void>;
}) {
  const { game, busy, run } = props;
  const { gameId, status, responderId } = game;
  const t = useT();
  const tn = useNames();
  const [data, setData] = useState<GameAnswersResponse>();
  const [error, setError] = useState<string>();
  const inRound = game.roundId !== undefined;
  const recruiting = status === "open" && responderId === undefined;

  const load = useCallback(async () => {
    try {
      setData(await api<GameAnswersResponse>("GET", `/admin/games/${gameId}/answers`));
      setError(undefined);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [gameId]);
  // 状態か回答者が変わったら読み直す。下書きでは使わない
  // biome-ignore lint/correctness/useExhaustiveDependencies: 状態と回答者は読み直しの合図
  useEffect(() => {
    if (status !== "draft") void load();
  }, [status, responderId, load]);
  const refresh = useCallback(() => {
    if (status === "open") void load();
  }, [status, load]);
  useAutoRefresh(refresh, REFRESH_MS);

  const nameOf = (a: { displayName?: string }) =>
    a.displayName ? tn.name(a.displayName) : t("（不明なユーザ）", "(unknown user)");
  const joined = data?.answers.filter((a) => a.role === "responder" || a.role === "audience") ?? [];
  const candidates = joined.filter((a) => a.role === "responder");
  const responder = data?.answers.find((a) => a.userId === responderId);
  const responderName = responder ? nameOf(responder) : "…";
  // 観客の人数は API が数える（全員を観客にするゲームでは、押していない人も数える。#457）
  const audienceCount = data?.audienceCount ?? joined.filter((a) => a.userId !== responderId).length;
  const points = (
    <p className="small game-number-correct">
      {t(
        `正解なら回答者に ${game.responderPoints} 点・不正解なら観客の全員に ${game.audiencePoints} 点`,
        `Correct: ${pts(game.responderPoints)} to the responder · wrong: ${pts(game.audiencePoints)} to everyone in the audience`,
      )}
      {!game.audienceAll && t("（観客は押した人だけ）", " (audience: only those who join)")}
    </p>
  );

  // 一覧は自動で変わるので、押した人の名前を出して確かめる（承認すると問題が全員に見え、取り消しても見えたことは戻せない）
  const approve = async (a: GameAnswersResponse["answers"][number]) => {
    const question = tr(
      `${nameOf(a)} さんを回答者に承認します。参加を締め切り、全員に問題が見えます。よろしいですか？`,
      `Approve ${nameOf(a)} as the responder? Entry closes and everyone sees the question.`,
    );
    if (!(await confirmDialog(question))) return;
    await run(() => api<GameResponse>("POST", `/admin/games/${gameId}/responder`, { userId: a.userId }));
    await load();
  };
  const revoke = () =>
    run(() => api<GameResponse>("DELETE", `/admin/games/${gameId}/responder`, { userId: responderId }));
  const judge = async (verdict: ChallengeVerdict) => {
    const ja = verdict === "correct" ? "正解" : "不正解";
    const en = verdict === "correct" ? "correct" : "wrong";
    const award =
      verdict === "correct"
        ? tr(
            `${responderName} さんに ${game.responderPoints} 点が入ります。`,
            `${responderName} gets ${pts(game.responderPoints)}.`,
          )
        : tr(
            `観客の ${audienceCount} 人に ${game.audiencePoints} 点ずつ入ります。`,
            `The audience (${people(audienceCount)}) gets ${pts(game.audiencePoints)} each.`,
          );
    const question =
      status === "open" && inRound
        ? tr(
            `「${game.name}」を「${ja}」と判定します。次へ進むと、${award}よろしいですか？`,
            `Judge “${game.name}” as ${en}? When you move on: ${award}`,
          )
        : status === "confirmed"
          ? tr(
              `「${game.name}」の判定を「${ja}」に変えます。${award}前の判定で入ったポイントは消えます。よろしいですか？`,
              `Change the verdict of “${game.name}” to ${en}? ${award} Points from the previous verdict are removed.`,
            )
          : tr(
              `「${ja}」と判定して「${game.name}」を終了します。${award}よろしいですか？`,
              `Judge as ${en} and end “${game.name}”? ${award}`,
            );
    if (!(await confirmDialog(question))) return;
    await run(() =>
      api<GameResponse>("POST", `/admin/games/${gameId}/judge`, {
        verdict,
        // 確認に出した回答者と判定のままのときだけ受け付けてもらう
        responderId,
        currentVerdict: game.verdict ?? null,
      }),
    );
  };

  if (status === "draft") return points;
  return (
    <div className="game-challenge">
      {points}
      {error && <p className="error">{error}</p>}
      {recruiting && (
        <>
          <h3>{t("回答者の希望者（押した順）", "Volunteers to respond (in order)")}</h3>
          {candidates.length === 0 ? (
            <p className="muted small">
              {t(
                "まだいません。参加者が「回答者として参加」を押すと、ここに並びます。",
                "None yet. People who tap “Join as the responder” appear here.",
              )}
              {inRound &&
                t(
                  "誰もいないままでは次へ進めません。誰かに押してもらってください。終わった問題があれば、「ここで終了」でそこまでの結果を残して終えることもできます。",
                  " You can’t move on without one. Ask someone to tap it. If any question has ended, you can also use “End here” to keep the results so far.",
                )}
            </p>
          ) : (
            <ol className="game-challenge-candidates">
              {candidates.map((a) => (
                <li key={a.userId}>
                  <span className="game-challenge-name">{nameOf(a)}</span>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => approve(a)}
                    disabled={busy}
                    aria-label={t(`${nameOf(a)} さんを回答者に承認`, `Approve ${nameOf(a)} as the responder`)}
                  >
                    {t("承認", "Approve")}
                  </button>
                </li>
              ))}
            </ol>
          )}
          <p className="muted small">
            {game.audienceAll
              ? t(
                  "回答者以外の全員が観客です（押していない人も、判定したときの登録者は全員）。承認すると参加を締め切ります。問題は、承認するまで参加者に見えません。",
                  "Everyone but the responder is in the audience (all registered people when you judge, tapped or not). Approving closes entry. Participants can’t see the question until then.",
                )
              : t(
                  `観客 ${joined.length - candidates.length} 人。承認すると参加を締め切り、選ばれなかった希望者は観客になります。問題は、承認するまで参加者に見えません。`,
                  `Audience: ${joined.length - candidates.length}. Approving closes entry, and the other volunteers join the audience. Participants can’t see the question until then.`,
                )}
          </p>
        </>
      )}
      {responderId !== undefined && (
        <p>
          {t("回答者: ", "Responder: ")}
          <strong>{responderName}</strong>
          <span className="muted small">{t(`・観客 ${audienceCount} 人`, ` · audience: ${audienceCount}`)}</span>
        </p>
      )}
      {status === "open" && responderId !== undefined && game.verdict === undefined && (
        <>
          <p className="muted small">
            {inRound
              ? t(
                  "回答者の答えを聞いて判定してください。判定すると、次へ進めるようになります。",
                  "Listen to the answer and judge it. You can move on after judging.",
                )
              : t(
                  "回答者の答えを聞いて判定してください。判定すると、ゲームも終了します。",
                  "Listen to the answer and judge it. Judging also ends the game.",
                )}
          </p>
          <div className="game-challenge-judge">
            <button type="button" className="primary" onClick={() => judge("correct")} disabled={busy || !data}>
              {t("正解", "Correct")}
            </button>
            <button type="button" className="danger" onClick={() => judge("wrong")} disabled={busy || !data}>
              {t("不正解", "Wrong")}
            </button>
            <button type="button" onClick={revoke} disabled={busy}>
              {t("承認を取り消す", "Undo approval")}
            </button>
          </div>
        </>
      )}
      {status === "open" && game.verdict && (
        <p className="muted small">
          {t(
            "まだポイントは入っていません。「次の問題へ」か、最後の問題ならラウンドの「終了」で入ります。",
            "No points yet. They’re awarded when you press “Next question”, or “End” on the last question.",
          )}
        </p>
      )}
      {game.verdict && (
        <p className="game-challenge-verdict">
          {t("判定: ", "Verdict: ")}
          <strong>{game.verdict === "correct" ? t("正解", "Correct") : t("不正解", "Wrong")}</strong>
          <button
            type="button"
            onClick={() => judge(game.verdict === "correct" ? "wrong" : "correct")}
            disabled={busy || !data}
          >
            {game.verdict === "correct"
              ? t("不正解に変える", "Change to wrong")
              : t("正解に変える", "Change to correct")}
          </button>
        </p>
      )}
    </div>
  );
}
