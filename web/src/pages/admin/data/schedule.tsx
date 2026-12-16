import {
  formatScheduleRange,
  type RoundsResponse,
  type ScheduleColor,
  type ScheduleItemRequest,
  type ScheduleItemResponse,
  type ScheduleResponse,
} from "@partally/shared";
import type { ScheduleFile, ScheduleFileItem } from "@partally/shared/schedule-file";
import { ApiError, api } from "../../../api";
import { SCHEDULE_COLOR_LABELS, scheduleColorClass } from "../../../components/ScheduleTimeline";
import { useT } from "../../../i18n";
import type { PlannedRoundItem } from "./scheduleRounds";

/**
 * 今のスケジュール（項目・ラウンドの項目・イベントの日付）を書き出す形にする。ラウンドの項目は、ラウンドの名前と並びで表す。
 * 消したラウンドにつながったままの項目は、行うラウンドが無いので書き出さない（#418）
 */
export async function exportSchedule(): Promise<ScheduleFile> {
  const [{ items, roundItems = [], date }, { rounds }] = await Promise.all([
    api<ScheduleResponse>("GET", "/admin/schedule"),
    api<RoundsResponse>("GET", "/admin/rounds"),
  ]);
  return {
    date: date || undefined,
    items,
    roundItems: roundItems.flatMap(({ startMinute, durationMinutes, detail, color, roundId }) => {
      const position = rounds.findIndex((r) => r.roundId === roundId);
      if (position < 0) return [];
      return [{ startMinute, durationMinutes, detail, color, round: { name: rounds[position]!.name, position } }];
    }),
  };
}

/** スケジュールの項目を 1 件作る */
export async function importScheduleItem(item: ScheduleFileItem): Promise<void> {
  await api<ScheduleItemResponse>("POST", "/admin/schedule", item);
}

/** 置き換えで消した直後のラウンドの項目が、サーバの一覧（少し遅れて反映される）に残っていて断られたときに、送り直す回数と間 */
const OVERLAP_RETRIES = 5;
const OVERLAP_RETRY_MS = 1_000;

/**
 * ラウンドの項目を 1 件作る（つなぐラウンドの名前をタイトルにする）。afterRemoval は、今のラウンドの項目を消した直後か
 * （消した項目と重なるとして断られることがあるので、間を空けて送り直す）
 */
export async function importRoundItem({ item, target }: PlannedRoundItem, afterRemoval: boolean): Promise<void> {
  const { startMinute, durationMinutes, detail, color } = item;
  const body: ScheduleItemRequest = {
    title: target!.name,
    detail,
    startMinute,
    durationMinutes,
    color,
    roundId: target!.roundId!,
  };
  for (let tries = 0; ; tries++) {
    try {
      await api<ScheduleItemResponse>("POST", "/admin/schedule", body);
      return;
    } catch (e) {
      if (!afterRemoval || tries >= OVERLAP_RETRIES || !(e instanceof ApiError && e.status === 409)) throw e;
      await new Promise((resolve) => setTimeout(resolve, OVERLAP_RETRY_MS));
    }
  }
}

/** 項目の色の見本 */
function ColorSwatch(props: { color?: ScheduleColor }) {
  const t = useT();
  return (
    <span
      className={`schedule-swatch${scheduleColorClass(props.color)}`}
      role="img"
      aria-label={props.color ? t(...SCHEDULE_COLOR_LABELS[props.color]) : t("標準の色", "Default color")}
    />
  );
}

/**
 * 取り込む項目の一覧（時刻・列（列の名前・参加者に見せない列か）・タイトル・詳細の 1 行目）。
 * ラウンドの項目は最後にまとめ、取り込まないものには理由を出す（#418）
 */
export function SchedulePreview(props: {
  items: ScheduleFileItem[];
  roundItems: PlannedRoundItem[];
  /** ゲームも一緒に取り込むか（つなぐラウンドが無いときの理由が変わる） */
  withGames: boolean;
}) {
  const t = useT();
  const reason = (problem: NonNullable<PlannedRoundItem["problem"]>) =>
    problem === "overlap"
      ? t("取り込みません: ほかのラウンドの項目と時間が重なっています", "Not imported: overlaps another round item")
      : props.withGames
        ? t(
            "取り込みません: ファイルのゲームに、このラウンドがありません",
            "Not imported: this round isn’t among the file’s games",
          )
        : t(
            "取り込みません: 今のラウンドに、同じ名前のものがありません",
            "Not imported: no current round has the same name",
          );
  return (
    <table className="import-table">
      <thead>
        <tr>
          <th>{t("時刻", "Time")}</th>
          <th className="num">{t("列", "Column")}</th>
          <th>{t("タイトル", "Title")}</th>
          <th>{t("詳細", "Details")}</th>
        </tr>
      </thead>
      <tbody>
        {props.items.map((item, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: ファイルの中の並びで、取り込みの間は変わらない
          <tr key={i}>
            <td className="nowrap">{formatScheduleRange(item)}</td>
            <td className="num nowrap">
              {(item.column ?? 0) + 1}
              {item.columnName && <span className="small">{t(`「${item.columnName}」`, ` “${item.columnName}”`)}</span>}
              {item.hidden && <span className="muted small">{t("（見せない）", " (hidden)")}</span>}
            </td>
            <td>
              <ColorSwatch color={item.color} /> {item.title}
            </td>
            <td className="muted small">{item.detail.split("\n")[0]}</td>
          </tr>
        ))}
        {props.roundItems.map(({ item, problem }, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: ファイルの中の並びで、取り込みの間は変わらない
          <tr key={`round-${i}`}>
            <td className="nowrap">{formatScheduleRange(item)}</td>
            <td className="num nowrap">{t("ラウンド", "Round")}</td>
            <td>
              <ColorSwatch color={item.color} /> {item.round.name}
            </td>
            <td className="small">
              {problem ? (
                <div className="error">{reason(problem)}</div>
              ) : (
                <span className="muted">{item.detail.split("\n")[0]}</span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
