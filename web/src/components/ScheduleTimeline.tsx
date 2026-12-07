import {
  formatMinute,
  formatScheduleRange,
  localDate,
  type ScheduleColor,
  type ScheduleItemDto,
  type ScheduleStatus,
  scheduleColumnName,
  scheduleStatuses,
} from "@partally/shared";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useScheduleScale } from "../hooks/useScheduleScale";
import { type Lang, useLang, useT } from "../i18n";
import { Modal } from "./Modal";

const STATUS_LABEL: Partial<Record<ScheduleStatus, [ja: string, en: string]>> = {
  now: ["いま", "Now"],
};

/** 項目に選べる色の名前（編集画面・取り込みの一覧で見せる） */
export const SCHEDULE_COLOR_LABELS: Record<ScheduleColor, [ja: string, en: string]> = {
  orange: ["橙", "Orange"],
  yellow: ["黄", "Yellow"],
  green: ["緑", "Green"],
  cyan: ["水色", "Cyan"],
  blue: ["青", "Blue"],
  purple: ["紫", "Purple"],
  gray: ["灰", "Gray"],
};

/** 項目の色の CSS のクラス（前に空白を付ける）。標準（色が無い）なら空 */
export function scheduleColorClass(color: ScheduleColor | "" | undefined): string {
  return color ? ` schedule-color-${color}` : "";
}

/**
 * スケジュールの中身（日付と時間軸）。参加者の画面と、管理画面のプレビューで共通。
 * items は参加者に見せる項目（見せない列は除いて詰めたもの）。now の時刻で「いま」と今の線を決める。
 * viewport は時間軸を見る枠（管理画面のプレビューのスマホの枠）。縮尺は、その枠（無ければ画面）に 3 時間分が入る大きさにする
 */
export function ScheduleContent(props: {
  items: ScheduleItemDto[];
  date: string;
  now: Date;
  viewport?: RefObject<HTMLElement | null>;
}) {
  const { items, date, now } = props;
  const t = useT();
  const lang = useLang();
  if (items.length === 0) return <p className="muted">{t("まだスケジュールはありません。", "No schedule yet.")}</p>;
  const statuses = scheduleStatuses(items, now, date);
  return (
    <>
      {date && <p className="schedule-day">{formatDate(date, lang)}</p>}
      <ScheduleBoard items={items} statuses={statuses} now={now} date={date} viewport={props.viewport} />
    </>
  );
}

/** 列の最小の幅（px）。収まらないときは横にスクロールする */
const COLUMN_MIN_WIDTH = 140;
/** 左の時刻の列の幅（rem。CSS の .schedule-board .schedule-hours と同じ） */
const HOURS_WIDTH_REM = 2.5;

/**
 * 時間軸に、幹事が置いた列ごとに項目を並べる（管理画面のタイムラインから操作を除いた形）。
 * 同じ時間に並行する項目が横に並び、項目の高さは長さに合う。今の時刻に線を引き、開いたときはそこまでスクロールする。
 * 項目を押すと詳細を出す
 */
function ScheduleBoard(props: {
  items: ScheduleItemDto[];
  statuses: Map<string, ScheduleStatus>;
  now: Date;
  date: string;
  viewport?: RefObject<HTMLElement | null>;
}) {
  const { items, statuses } = props;
  const t = useT();
  // 時間軸の 1 分の高さ（px）。見る場所に 3 時間分が入る大きさ（useScheduleScale）。測る前は undefined
  const pxPerMinute = useScheduleScale(props.viewport);
  const [opened, setOpened] = useState<ScheduleItemDto>();
  const nowRef = useRef<HTMLSpanElement>(null);
  const scrolled = useRef(false);

  const columns = Math.max(1, ...items.map((i) => (i.column ?? 0) + 1));
  // 列の名前。どの列にも名前が無ければ、見出しを出さない
  const names = Array.from({ length: columns }, (_, c) => scheduleColumnName(items, c));
  const named = names.some(Boolean);
  const minWidth = `calc(${HOURS_WIDTH_REM}rem + ${columns * COLUMN_MIN_WIDTH}px)`;
  const start = Math.floor(Math.min(...items.map((i) => i.startMinute)) / 60) * 60;
  const end = Math.ceil(Math.max(...items.map((i) => i.startMinute + i.durationMinutes)) / 60) * 60;
  const hours: number[] = [];
  for (let m = start; m <= end; m += 60) hours.push(m);
  // 今の時刻の線は、その日（日付を決めていなければ毎日）の、時間軸の中にあるときだけ引く
  const minute = props.now.getHours() * 60 + props.now.getMinutes();
  const showNow = (!props.date || props.date === localDate(props.now)) && minute >= start && minute <= end;

  // 開いたときに一度だけ、今の時刻の辺りまで縦にスクロールする（開いたときに線が無ければ、後から線が出てもスクロールしない）。
  // 縮尺を測る前は、線の位置が決まらないので待つ
  useEffect(() => {
    if (scrolled.current || pxPerMinute === undefined) return;
    scrolled.current = true;
    if (nowRef.current) scrollToCenter(nowRef.current);
  });

  if (pxPerMinute === undefined) return null;
  return (
    <>
      <div className="schedule-board">
        {named && (
          <div className="schedule-board-heads" style={{ minWidth }}>
            {names.map((name, c) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: 列の番号そのもの
              <span key={c} className="schedule-board-head">
                {name}
              </span>
            ))}
          </div>
        )}
        <div className="schedule-timeline" style={{ minWidth }}>
          <div className="schedule-hours" aria-hidden="true">
            {hours.map((m) => (
              <span key={m} className="schedule-hour" style={{ top: (m - start) * pxPerMinute }}>
                {formatMinute(m)}
              </span>
            ))}
          </div>
          <ol
            className="schedule-grid readonly"
            style={{ height: (end - start) * pxPerMinute, backgroundSize: `100% ${30 * pxPerMinute}px` }}
          >
            {items.map((item) => {
              const status = statuses.get(item.itemId) ?? "none";
              const labels = STATUS_LABEL[status];
              const label = labels && t(...labels);
              const height = item.durationMinutes * pxPerMinute;
              const column = item.column ?? 0;
              return (
                <li
                  key={item.itemId}
                  className="schedule-board-slot"
                  style={{
                    top: (item.startMinute - start) * pxPerMinute,
                    height,
                    left: `${(column / columns) * 100}%`,
                    width: `${100 / columns}%`,
                  }}
                >
                  <BoardBlock
                    item={item}
                    status={status}
                    label={label}
                    height={height}
                    onOpen={() => setOpened(item)}
                  />
                </li>
              );
            })}
            {showNow && (
              <div className="schedule-now-line" style={{ top: (minute - start) * pxPerMinute }} aria-hidden="true">
                <span ref={nowRef} className="schedule-now-anchor" />
              </div>
            )}
          </ol>
        </div>
      </div>
      {opened && (
        <Modal className="dialog schedule-detail" label={opened.title} onClose={() => setOpened(undefined)}>
          <div className="card">
            <p className="schedule-item-time">{formatScheduleRange(opened)}</p>
            <h2>{opened.title}</h2>
            {opened.detail ? (
              <p className="schedule-item-detail">{opened.detail}</p>
            ) : (
              <p className="muted small">{t("詳細はありません。", "No details.")}</p>
            )}
            <div className="buttons">
              <button type="button" onClick={() => setOpened(undefined)}>
                {t("閉じる", "Close")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

/** 「2026-12-20」→「12月20日（日）」、英語では「Sun, Dec 20」 */
function formatDate(date: string, lang: Lang): string {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(y!, m! - 1, d!);
  if (lang === "en") return day.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  return `${m}月${d}日（${"日月火水木金土"[day.getDay()]}）`;
}

/**
 * el が縦の真ん中に来るよう、いちばん近い縦にスクロールできる枠（プレビューの枠など）だけをスクロールする。
 * 枠が無ければ画面をスクロールする（ダイアログの中なら、背面の画面は動かさない）。横にはスクロールしない
 */
function scrollToCenter(el: HTMLElement) {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (p instanceof HTMLDialogElement) return;
    const overflowY = getComputedStyle(p).overflowY;
    if ((overflowY === "auto" || overflowY === "scroll") && p.scrollHeight > p.clientHeight) {
      p.scrollTop += el.getBoundingClientRect().top - p.getBoundingClientRect().top - p.clientHeight / 2;
      return;
    }
  }
  window.scrollBy({ top: el.getBoundingClientRect().top - window.innerHeight / 2 });
}

/**
 * 参加者の画面の項目の中の大きさ（rem。CSS の .schedule-board .schedule-block と同じ）：上下の枠と余白、タイトルの 1 行の高さ。
 * 1 行も入らない低い項目（compact）は、余白を無くして小さい文字で 1 行だけ出す
 */
const BOARD_BLOCK_EDGE_REM = 0.375;
const BOARD_TITLE_LINE_REM = 1.1;
/** 詳細の行の上に空ける間（rem。CSS の gap と同じ） */
const BOARD_GAP_REM = 0.125;

/**
 * 参加者の画面の項目。時刻は出さず（押して出る詳細と読み上げには出す）、タイトルを折り返して項目の高さに入る行数だけ出し、
 * 入りきらなければ「…」で切る。詳細は、タイトルの下の残った高さに入る行数だけ出す（タイトルの高さは、折り返しで
 * 変わるので測る）。1 行も入らなければ「詳細あり」とだけ出す（低い項目には出さない）
 */
function BoardBlock(props: {
  item: ScheduleItemDto;
  status: ScheduleStatus;
  label: string | undefined;
  height: number;
  onOpen: () => void;
}) {
  const t = useT();
  const { item, status, label, height } = props;
  const titleRef = useRef<HTMLSpanElement>(null);
  const [detailLines, setDetailLines] = useState(0);
  const rem = remPx();
  const compact = height < (BOARD_BLOCK_EDGE_REM + BOARD_TITLE_LINE_REM) * rem;
  const titleLines = compact
    ? 1
    : Math.max(1, Math.floor((height - BOARD_BLOCK_EDGE_REM * rem) / (BOARD_TITLE_LINE_REM * rem)));

  // タイトルの高さ（折り返し・列の幅で変わる）を測って、詳細に残る行数を決める
  useLayoutEffect(() => {
    const title = titleRef.current;
    if (!title || !item.detail || compact) {
      setDetailLines(0);
      return;
    }
    const measure = () => {
      // 「詳細あり」を出している間は、タイトルの右を空けて狭めている（CSS の :has(.schedule-block-more)）。狭めたまま測ると
      // 折り返しが増え、詳細が入る項目でも「詳細あり」のままになるので、本来の幅で測る（同じ処理の中で戻すので、画面には出ない）
      const narrowed = title.style.maxWidth;
      title.style.maxWidth = "none";
      const titleHeight = title.offsetHeight;
      title.style.maxWidth = narrowed;
      const rest = height - BOARD_BLOCK_EDGE_REM * rem - titleHeight - BOARD_GAP_REM * rem;
      setDetailLines(Math.max(0, Math.floor(rest / (DETAIL_LINE_REM * rem))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(title);
    return () => observer.disconnect();
  }, [item.detail, compact, height, rem]);

  return (
    <button
      type="button"
      className={`schedule-block ${status}${scheduleColorClass(item.color)}${compact ? " compact" : ""}`}
      aria-current={status === "now" ? "time" : undefined}
      aria-label={`${formatScheduleRange(item)} ${item.title}${label ? t(`（${label}）`, ` (${label})`) : ""}`}
      onClick={props.onOpen}
    >
      {/* 狭い列・短い項目でもタイトルが隠れないよう、「いま」はタイトルの前に付ける */}
      <span ref={titleRef} className="schedule-block-title" style={{ WebkitLineClamp: titleLines }}>
        {label && <span className={`schedule-badge ${status}`}>{label}</span>}
        {item.title}
      </span>
      {item.detail &&
        !compact &&
        (detailLines > 0 ? (
          <span className="schedule-block-detail" style={{ WebkitLineClamp: detailLines }}>
            {item.detail}
          </span>
        ) : (
          height >= SHORT_BLOCK_HEIGHT && (
            <span className="schedule-block-more" aria-hidden="true">
              {t("詳細あり", "More")}
            </span>
          )
        ))}
    </button>
  );
}

/**
 * 項目の中で、時刻・タイトル・上下の余白が使う高さと、詳細の 1 行の高さ（rem。CSS の .schedule-block-detail の
 * line-height と同じ）。文字の大きさの設定に合わせて px にする
 */
const BLOCK_HEADER_REM = 2.875;
const DETAIL_LINE_REM = 1;
/** 時刻とタイトルを 1 行に並べる短い項目の高さ（px。これより低い項目には詳細も「詳細あり」も出さない） */
const SHORT_BLOCK_HEIGHT = 44;

function remPx(): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}

/**
 * 項目の中に出す詳細（改行もそのまま）。項目の高さに入る行数だけ出し、入りきらなければ「…」で切る。
 * 1 行も入らない項目には、詳細があることだけを右下に小さく出す（全文は、参加者の画面は押して出る詳細、
 * 管理画面は編集画面で見る）。reserved は下に空ける高さ（px。管理画面の長さを変える持ち手）
 */
export function ScheduleBlockDetail(props: { detail: string; height: number; reserved?: number }) {
  const t = useT();
  if (!props.detail || props.height < SHORT_BLOCK_HEIGHT) return null;
  const rem = remPx();
  const lines = Math.floor((props.height - BLOCK_HEADER_REM * rem - (props.reserved ?? 0)) / (DETAIL_LINE_REM * rem));
  if (lines < 1) {
    return (
      <span className="schedule-block-more" aria-hidden="true">
        {t("詳細あり", "More")}
      </span>
    );
  }
  return (
    <span className="schedule-block-detail" style={{ WebkitLineClamp: lines }}>
      {props.detail}
    </span>
  );
}
