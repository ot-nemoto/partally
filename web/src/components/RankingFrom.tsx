import { formatRecentTime } from "../format";
import { useT } from "../i18n";

/** ISO の時刻を、datetime-local の入力に入れる形（端末の時刻で「2026-12-24T19:00」）にする */
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 管理画面の Ranking・Trend の開始時刻（#400）。入れると、その時刻から後に入ったポイントだけで出す。
 * 「全期間に戻す」で消す
 */
export function RankingFrom(props: { from: string | undefined; onChange: (from: string | undefined) => void }) {
  const t = useT();
  return (
    <span className="ranking-from">
      <label>
        <span>{t("開始時刻", "Start time")}</span>
        <input
          type="datetime-local"
          className="ranking-from-input"
          value={props.from ? toLocalInput(props.from) : ""}
          onChange={(e) => {
            const time = Date.parse(e.target.value);
            props.onChange(Number.isNaN(time) ? undefined : new Date(time).toISOString());
          }}
        />
      </label>
      {props.from && (
        <button type="button" onClick={() => props.onChange(undefined)}>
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
