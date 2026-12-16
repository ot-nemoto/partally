import { useEffect, useRef, useState } from "react";
import { formatRecentTime } from "../format";
import { useT } from "../i18n";

/**
 * 管理画面の Ranking・Trend の開始時刻（#400・#403）。時刻だけを入れ、日付はイベントの日付（無ければ今日）。
 * 入れると、その日時から後に入ったポイントだけで出す。「全期間に戻す」で消す（どちらも設定に保存する）。
 * 打っている途中の値（分の 1 桁目だけ・消した途中の空など）を保存しないよう、入力中は画面だけで持ち、
 * 入力欄から離れたときか Enter で確定して保存する
 */
export function RankingFrom(props: { time: string; onChange: (time: string) => void }) {
  const t = useT();
  const [draft, setDraft] = useState(props.time);
  const editing = useRef(false);
  /** 最後に確定した値（Enter の後に入力欄から離れても、同じ値を 2 回保存しない） */
  const committed = useRef(props.time);
  // 保存した値や、ほかの幹事が変えた値（保存のときに読み直したもの）は、入力中でなければ入力欄に映す
  useEffect(() => {
    if (editing.current) return;
    committed.current = props.time;
    setDraft(props.time);
  }, [props.time]);
  const commit = () => {
    editing.current = false;
    if (draft === committed.current) return;
    committed.current = draft;
    props.onChange(draft);
  };
  return (
    <span className="ranking-from">
      <label>
        <span>{t("開始時刻", "Start time")}</span>
        <input
          type="time"
          className="ranking-from-input"
          value={draft}
          onChange={(e) => {
            editing.current = true;
            setDraft(e.target.value);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
          }}
        />
      </label>
      {props.time && (
        <button
          type="button"
          onClick={() => {
            editing.current = false;
            committed.current = "";
            setDraft("");
            props.onChange("");
          }}
        >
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
