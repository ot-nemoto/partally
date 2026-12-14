import { formatRecentTime } from "../format";
import { useT } from "../i18n";

/**
 * 管理画面の Ranking・Trend の開始時刻（#400・#403）。時刻だけを入れ、日付はイベントの日付（無ければ今日）。
 * 入れると、その日時から後に入ったポイントだけで出す。「全期間に戻す」で消す（どちらも設定に保存する）
 */
export function RankingFrom(props: { time: string; onChange: (time: string) => void }) {
  const t = useT();
  return (
    <span className="ranking-from">
      <label>
        <span>{t("開始時刻", "Start time")}</span>
        <input
          type="time"
          className="ranking-from-input"
          value={props.time}
          onChange={(e) => props.onChange(e.target.value)}
        />
      </label>
      {props.time && (
        <button type="button" onClick={() => props.onChange("")}>
          {t("全期間に戻す", "Show all time")}
        </button>
      )}
    </span>
  );
}

/** 開始時刻を指定しているときの知らせ（何時からのポイントか） */
export function RankingFromNote(props: { from: string | undefined; prizes?: boolean }) {
  const t = useT();
  if (!props.from) return null;
  const time = formatRecentTime(props.from);
  return (
    <p className="ranking-from-note" role="status">
      {t(`${time} からのポイントで出しています。`, `Showing points earned since ${time}.`)}
      {props.prizes &&
        t(
          "景品は全期間の順位で渡すので、ここには添えません。",
          " Prizes follow the all-time ranking, so they aren’t shown here.",
        )}
    </p>
  );
}
