import { formatScheduleRange, type GameDto, type RoundDto, type ScheduleItemDto } from "@partally/shared";
import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { Modal } from "../../../components/Modal";
import { formatRemaining, useRemainingMs } from "../../../components/RoundTimer";
import { useLang, useT } from "../../../i18n";
import { ROUND_STATUS_LABEL, RoundControls, roundPauseLabel, roundView, useRoundActions } from "../games/roundActions";

/**
 * スケジュールのブロックに出す、紐づけたラウンドの状態（#381）。名前・状態と、開催中なら進み具合・残り時間。
 * ラウンドが見つからなければ（消した）そう出す。時間になったら onTimeUp で読み直す（一覧を読むとサーバが終了する）
 */
export function BlockRoundStatus(props: { round: RoundDto | undefined; games: GameDto[]; onTimeUp: () => void }) {
  const { round } = props;
  const t = useT();
  const lang = useLang();
  const remaining = useRemainingMs(round?.status === "open" ? round.endsAt : undefined);
  const timeUp = remaining === 0;
  // 時間になったら 1 回だけ読み直す（読み直すたびに作り直される関数で、読み直しが続かないように）
  const onTimeUp = useRef(props.onTimeUp);
  onTimeUp.current = props.onTimeUp;
  useEffect(() => {
    if (timeUp) onTimeUp.current();
  }, [timeUp]);
  if (!round) {
    return <span className="schedule-block-round missing">{t("ラウンドが見つかりません", "Round not found")}</span>;
  }
  const view = roundView(round, props.games, lang);
  const parts = [
    t(...ROUND_STATUS_LABEL[round.status]),
    ...(round.status === "open" && view.sequential ? [view.progressText] : []),
    ...(remaining === undefined
      ? []
      : [
          timeUp
            ? t("時間になりました", "Time’s up")
            : t(`残り ${formatRemaining(remaining)}`, `${formatRemaining(remaining)} left`),
        ]),
  ];
  return (
    <span className={`schedule-block-round status-${round.status}`}>
      <span aria-hidden="true">🎯 </span>
      {round.name}
      <span className="schedule-block-round-state">（{parts.join("・")}）</span>
    </span>
  );
}

/**
 * 紐づけたラウンドの操作（#381）。ラウンドの画面のカードと同じ操作（開始・次の問題へ・中断・ラウンドを中断・終了・終了の取り消し）と
 * 確認の文言を使う。ロック中も操作できる（ロックで止めるのはスケジュールの変更だけ）。ロック中でなければ、項目の編集も開ける
 */
export function ScheduleRoundDialog(props: {
  item: ScheduleItemDto;
  round: RoundDto | undefined;
  games: GameDto[];
  /** ゲームかラウンドが開催中（開始できない） */
  hasOpen: boolean;
  locked: boolean;
  onClose: () => void;
  onEdit: (item: ScheduleItemDto) => void;
  onSaved: (round: RoundDto) => void;
  onChanged: () => Promise<void>;
}) {
  const { item, round } = props;
  const t = useT();
  const lang = useLang();
  const actions = useRoundActions({ onSaved: props.onSaved, onChanged: props.onChanged });
  const { busy } = actions;
  const title = `${formatScheduleRange(item)} ${item.title}`;
  const view = round && roundView(round, props.games, lang);
  return (
    <Modal className="dialog schedule-round-dialog" label={title} onClose={props.onClose} closable={!busy}>
      <div className="card">
        <h2>{title}</h2>
        {!round || !view ? (
          <p className="error">
            {t(
              "紐づけたラウンドが見つかりません（削除された可能性があります）。項目の編集で紐づけ直してください。",
              "The linked round wasn’t found (it may have been deleted). Link another round by editing the item.",
            )}
          </p>
        ) : (
          <article className={`round-card game-${round.status}`}>
            <RoundControls
              round={round}
              view={view}
              actions={actions}
              hasOpen={props.hasOpen}
              onTimeUp={() => void props.onChanged()}
            />
            <h3 className="game-name">{round.name}</h3>
            {view.games.length === 0 ? (
              <p className="muted small">{t("まだゲームが入っていません。", "No games yet.")}</p>
            ) : (
              <ol className="round-card-games">
                {view.games.map((g) => (
                  <li key={g.gameId}>
                    {g.name}
                    {view.sequential && round.status === "open" && g.status !== "draft" && (
                      <span className={`status status-${g.status} small`}>
                        {g.status === "open" ? t("出題中", "Live") : t("終了", "Ended")}
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            )}
            <div className="actions game-actions">
              {round.status === "open" && (
                <button
                  type="button"
                  className="game-actions-left"
                  onClick={() => actions.pause(round, view)}
                  disabled={busy}
                >
                  {roundPauseLabel(view)}
                </button>
              )}
              {round.status === "confirmed" && (
                <button type="button" onClick={() => actions.undo(round)} disabled={busy}>
                  {t("終了を取り消す", "Undo end")}
                </button>
              )}
            </div>
          </article>
        )}
        <div className="buttons">
          <Link to="/admin/games/rounds" className="link schedule-round-link">
            {t("ラウンドの画面を開く", "Open rounds")}
          </Link>
          <button
            type="button"
            onClick={() => props.onEdit(item)}
            disabled={busy || props.locked}
            title={props.locked ? t("ロック中は編集できません", "Can’t edit while locked") : undefined}
          >
            {t("項目を編集", "Edit item")}
          </button>
          <button type="button" onClick={props.onClose} disabled={busy}>
            {t("閉じる", "Close")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
