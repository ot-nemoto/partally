import type { ChallengeVerdict, GameAnswersResponse, GameDto, GameResponse } from "@partally/shared";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../../../api";
import { confirmDialog } from "../../../components/ConfirmDialog";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useOnReload } from "../../../hooks/useReload";
import { people, pts, tr, useT } from "../../../i18n";

/** 開催中に参加した人を読み直す間隔（参加者の画面の確認と同じくらい） */
const REFRESH_MS = 3_000;

/**
 * 代表チャレンジのカードの中身（#427）。募集中は回答者の希望者を押した順に出して 1 人を承認し、
 * 承認した後は「正解」「不正解」で判定して終了する。終了した後は判定を直せる。
 * 参加した人は開催中だけ自動で読み直す（幹事が「更新」を押さなくても希望者が並び、承認した後に 1 度読めなくても判定できるように。#429）
 */
export function ChallengePanel(props: {
  game: GameDto;
  busy: boolean;
  run: (action: () => Promise<GameResponse | undefined>) => Promise<void>;
}) {
  const { game, busy, run } = props;
  const { gameId, status, responderId } = game;
  const t = useT();
  const [data, setData] = useState<GameAnswersResponse>();
  const [error, setError] = useState<string>();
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
  useOnReload(
    useCallback(() => {
      if (status !== "draft") void load();
    }, [status, load]),
  );

  const nameOf = (a: { displayName?: string }) => a.displayName ?? t("（不明なユーザ）", "(unknown user)");
  const joined = data?.answers.filter((a) => a.role === "responder" || a.role === "audience") ?? [];
  const candidates = joined.filter((a) => a.role === "responder");
  const responder = data?.answers.find((a) => a.userId === responderId);
  const responderName = responder ? nameOf(responder) : "…";
  const audienceCount = joined.filter((a) => a.userId !== responderId).length;
  const points = (
    <p className="small game-number-correct">
      {t(
        `正解なら回答者に ${game.responderPoints} 点・不正解なら観客の全員に ${game.audiencePoints} 点`,
        `Correct: ${pts(game.responderPoints)} to the responder · wrong: ${pts(game.audiencePoints)} to everyone in the audience`,
      )}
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
      status === "confirmed"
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
            {t(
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
      {status === "open" && responderId !== undefined && (
        <>
          <p className="muted small">
            {t(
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
      {status === "confirmed" && game.verdict && (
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
