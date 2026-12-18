import {
  arrangeScheduleColumns,
  DAY_MINUTES,
  formatMinute,
  formatScheduleRange,
  type GameDto,
  type GamesResponse,
  placedScheduleColumnName,
  placedScheduleHidden,
  type RoundDto,
  type RoundsResponse,
  SCHEDULE_COLORS,
  SCHEDULE_COLUMN_NAME_MAX_LENGTH,
  SCHEDULE_DETAIL_MAX_LENGTH,
  SCHEDULE_MIN_DURATION,
  SCHEDULE_TITLE_MAX_LENGTH,
  type ScheduleColor,
  type ScheduleColumnRequest,
  type ScheduleItemDto,
  type ScheduleItemRequest,
  type ScheduleItemResponse,
  type ScheduleLockRequest,
  type ScheduleLockResponse,
  type ScheduleResponse,
  type SettingsResponse,
  scheduleColumnName,
} from "@partally/shared";
import { type FormEvent, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../../api";
import { confirmDialog } from "../../components/ConfirmDialog";
import { Modal } from "../../components/Modal";
import { PageTitle } from "../../components/PageTitle";
import { useTimeUpRetry } from "../../components/RoundTimer";
import { SCHEDULE_COLOR_LABELS, ScheduleBlockDetail, scheduleColorClass } from "../../components/ScheduleTimeline";
import { SwitchField } from "../../components/SwitchField";
import { useFreshList } from "../../hooks/useFreshList";
import { MIN_PX_PER_MINUTE, useScheduleScale } from "../../hooks/useScheduleScale";
import { tr, useT } from "../../i18n";
import { ROUND_STATUS_LABEL } from "./games/roundActions";
import { SchedulePreviewDialog } from "./schedule/SchedulePreviewDialog";
import { BlockRoundStatus, ScheduleRoundDialog } from "./schedule/ScheduleRound";

/**
 * 下の端をドラッグして長さを変えられる、最も短い項目の長さ（分）。10 分以下の項目は、指で触れる範囲が持ち手に
 * かかって移動できなくなるので、持ち手を出さない（長さは編集ダイアログで変える）
 */
const RESIZE_MIN_DURATION = 15;
/** ドラッグ・新しい項目の時刻の刻み（分） */
const SNAP = SCHEDULE_MIN_DURATION;
/** 項目が無いときに見せる時間帯 */
const DEFAULT_RANGE = { start: 17 * 60, end: 23 * 60 };
/** 新しい項目の所要時間 */
const NEW_DURATION = 30;
/** ドラッグとみなす最小の移動量（px）。これより小さければクリック（編集）として扱う */
const DRAG_THRESHOLD = 4;
/** 所要時間のボタン（分） */
const DURATION_CHOICES = [5, 10, 15, 20, 30, 45, 60, 90, 120];

/**
 * 編集中の項目。新しく作るときは、置く列（column）も持つ。round はラウンドの列の項目か（新しく作るときはラウンドの列を押したか。
 * 直すときは項目がラウンドを持つか。#388）
 */
type Editing = {
  item?: ScheduleItemDto;
  startMinute: number;
  durationMinutes: number;
  column?: number;
  round?: boolean;
};

interface Drag {
  pointerId: number;
  itemId: string;
  mode: "move" | "resize";
  startY: number;
  dy: number;
  /** 押したときと今の、指・ポインタの横の位置（列を超えて動かすときに、どの列の上にあるかを決める） */
  startX: number;
  x: number;
  /** 時間軸（列を並べる所）の左端と幅 */
  gridLeft: number;
  gridWidth: number;
  /** つかんだときの 1 分の高さ（px）。ドラッグの途中で縮尺が変わっても、動かした量を同じ時間に読む */
  pxPerMinute: number;
  moved: boolean;
}

const snap = (minute: number) => Math.round(minute / SNAP) * SNAP;

/**
 * 列と見せるか・列の名前を決め直した一覧（placedId の項目が重なれば右に列を足し、何もない列は詰める。
 * placedId の項目は置いた列の見せるか・名前に合わせる。サーバと同じ決まり）
 */
function arranged(items: ScheduleItemDto[], placedId?: string): ScheduleItemDto[] {
  const columns = arrangeScheduleColumns(items, placedId);
  const hidden = placedId === undefined ? undefined : placedScheduleHidden(items, placedId);
  const columnName = placedId === undefined ? undefined : placedScheduleColumnName(items, placedId);
  return items.map((i) => {
    const next = { ...i, column: columns.get(i.itemId) ?? 0 };
    if (i.itemId !== placedId) return next;
    next.hidden = hidden!;
    if (columnName) next.columnName = columnName;
    else delete next.columnName;
    return next;
  });
}

/** ふつうの列の項目だけを並べ直し、ラウンドの列の項目（列を持たない。#388）はそのまま残す */
function arrangedAll(items: ScheduleItemDto[], placedId?: string): ScheduleItemDto[] {
  const placed = items.find((i) => i.itemId === placedId);
  if (placed?.roundId) return items;
  return [
    ...arranged(
      items.filter((i) => !i.roundId),
      placedId,
    ),
    ...items.filter((i) => i.roundId),
  ];
}

/** 一覧の応答の、ふつうの列とラウンドの列の項目をまとめる（画面では 1 つの一覧で持ち、表示で分ける。#388） */
const allItemsOf = (res: ScheduleResponse) => [...res.items, ...(res.roundItems ?? [])];

/** 列の呼び名（名前が無ければ「列 N」） */
function columnLabel(items: ScheduleItemDto[], column: number, t: ReturnType<typeof useT>): string {
  return scheduleColumnName(items, column) ?? t(`列 ${column + 1}`, `Column ${column + 1}`);
}
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/**
 * スケジュールの作成。縦の時間軸に項目をブロックで置き、ブロックの中央をドラッグすると開始時刻と列、
 * 下の端をドラッグすると所要時間を変える（5 分刻み）。空いている所を押すとその時刻・列に新しい項目を作り、
 * ブロックを押す（Enter）と編集する。列は幹事が置いたまま勝手に並べ替えず、同じ列で時間が重なったら
 * すぐ右に列を足して移し、何もない列は詰める（arrangeScheduleColumns。サーバも同じ決まりで保存する）
 */
export function AdminSchedule() {
  const t = useT();
  const [items, setItems] = useState<ScheduleItemDto[]>();
  const [date, setDate] = useState("");
  /** ロック中か（サーバに保存し、ほかの幹事の画面もロックされる。ロック中は項目・列・日付を変えられない。#379） */
  const [locked, setLocked] = useState(false);
  const [lockBusy, setLockBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<Editing>();
  /** ラウンドを操作している項目（紐づけたラウンドの操作のダイアログ。#381） */
  const [operating, setOperating] = useState<ScheduleItemDto>();
  /** 紐づけるラウンドと、その操作に要るゲーム（ラウンドの状態・できない理由を決める） */
  const [rounds, setRounds] = useState<RoundDto[]>([]);
  const [games, setGames] = useState<GameDto[]>([]);
  const [previewing, setPreviewing] = useState(false);
  /** 名前を付けている列（開いた間に列が詰まっても同じ列を指せるよう、列の項目も覚える） */
  const [naming, setNaming] = useState<{ column: number; itemIds: string[] }>();
  const [drag, setDrag] = useState<Drag>();
  /** 時間帯を手で広げた分（分） */
  const [extra, setExtra] = useState({ before: 0, after: 0 });
  // タイムラインの 1 分の高さ（px）。画面からヘッダーとタイトルの行を除いた所に 3 時間分が入る大きさ（useScheduleScale）
  const pxPerMinute = useScheduleScale() ?? MIN_PX_PER_MINUTE;

  // 保存・削除の直後に取り直した一覧が古くても、保存したものを出し、削除したものを出さない
  const { saved, removed, merge, apply } = useFreshList(itemIdOf);
  // ラウンドも、操作の直後に取り直した一覧が古くても、操作の応答のラウンドを出す
  const roundsFresh = useFreshList(roundIdOf);

  const load = useCallback(async () => {
    try {
      // ゲームはラウンドの後に読む。間に自動で次の問題へ切り替わっても、ラウンドだけが新しくなって前の問題の表示が残らないように
      // （ラウンドのほうが古いだけなら、時間を過ぎているのでもう一度読み直す。#421）
      const [res, [roundList, gameList]] = await Promise.all([
        api<ScheduleResponse>("GET", "/admin/schedule"),
        api<RoundsResponse>("GET", "/admin/rounds").then(
          async (rounds) => [rounds, await api<GamesResponse>("GET", "/admin/games")] as const,
        ),
      ]);
      setItems(merge(allItemsOf(res)));
      setDate(res.date);
      setLocked(res.locked === true);
      setRounds(roundsFresh.merge(roundList.rounds));
      setGames(gameList.games);
      setError(undefined);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [merge, roundsFresh.merge]);
  useEffect(() => {
    void load();
  }, [load]);
  // 紐づけたラウンドが開催中で制限時間があれば、時間になったら読み直す（一覧を読むとサーバが終了する・次の問題に切り替える。#381）。
  // 開催中にできるのは 1 つだけなので、同じラウンドを複数の項目に紐づけても、読み直しは 1 つにまとめる
  // 時間になって答えを出している間（#482）は、次の問題を出す時刻に読み直す
  const linked = rounds.find((r) => r.status === "open" && items?.some((i) => i.roundId === r.roundId));
  const revealing =
    linked?.endsAt !== undefined &&
    linked.revealEndsAt !== undefined &&
    Date.parse(linked.endsAt) <= Date.now() &&
    Date.now() < Date.parse(linked.revealEndsAt);
  const linkedEndsAt = revealing ? linked?.revealEndsAt : linked?.endsAt;
  // ラウンドの列の項目（#388）と、ふつうの列の項目
  const roundList = (items ?? []).filter((i) => i.roundId);
  const list = (items ?? []).filter((i) => !i.roundId);
  useTimeUpRetry(linkedEndsAt, load);

  async function toggleLock(next: boolean) {
    setLockBusy(true);
    try {
      const res = await api<ScheduleLockResponse>("PUT", "/admin/schedule/lock", {
        locked: next,
      } satisfies ScheduleLockRequest);
      setLocked(res.locked);
      // 編集・名前付けの途中でロックしたら閉じる（保存しても断られるため）
      if (res.locked) {
        setEditing(undefined);
        setNaming(undefined);
      }
      setError(undefined);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLockBusy(false);
    }
  }

  async function saveDate(next: string) {
    setDate(next);
    try {
      // 日付は設定の一部なので、今の設定に日付だけを差し替えて保存する
      const { settings } = await api<SettingsResponse>("GET", "/admin/settings");
      await api<SettingsResponse>("PUT", "/admin/settings", { ...settings, scheduleDate: next });
    } catch (e) {
      // ほかの幹事がロックした後などで断られたら、保存されている日付とロックの状態に戻す（読み直すとエラーの表示が
      // 消えるので、断られた理由はその後に出す）
      await load();
      setError(errorMessage(e));
    }
  }

  /**
   * 時刻・長さ・列を変えて保存する。先に画面を変え（重なりで足す列・詰める列もサーバと同じ決まりで決める）、
   * 保存できたらサーバの内容で読み直す。失敗したら読み直して元に戻す
   */
  async function saveMove(updated: ScheduleItemDto) {
    setItems(
      (list) =>
        list &&
        arrangedAll(
          list.map((i) => (i.itemId === updated.itemId ? updated : i)),
          updated.itemId,
        ),
    );
    try {
      // 列の名前・見せるかは送らない（サーバが置いた列に合わせて決める。手元の古い値で、列の名前の変更を戻さないため）。
      // 紐づけたラウンドも送らない（今のまま。消したラウンドに紐づいた項目も動かせ、ほかの画面で直した紐づけを戻さないため）。
      // ラウンドの列の項目は列も送らない（ラウンドの列から動かさない。#388）
      const { itemId, columnName: _name, hidden: _hidden, roundId, column, ...rest } = updated;
      const body = roundId ? rest : { ...rest, column };
      saved(
        (await api<ScheduleItemResponse>("PUT", `/admin/schedule/${itemId}`, body satisfies ScheduleItemRequest)).item,
      );
    } catch (e) {
      alert(errorMessage(e));
    }
    await load();
  }

  /** 列を参加者に見せるかを切り替える（その列の項目をまとめて）。先に画面を変え、保存できたらサーバの内容にする */
  async function toggleColumn(column: number, hidden: boolean) {
    setItems((list) => list?.map((i) => (!i.roundId && i.column === column ? { ...i, hidden } : i)));
    try {
      const res = await api<ScheduleResponse>("PUT", `/admin/schedule/columns/${column}`, {
        hidden,
      } satisfies ScheduleColumnRequest);
      savedColumn(res.items, column);
      setItems(merge(allItemsOf(res)));
    } catch (e) {
      alert(errorMessage(e));
      await load();
    }
  }

  /**
   * 列をまとめて変えた応答の、その列の項目を保存したものとして覚える。項目を保存した直後（FRESH_MS の間）は
   * 手元に覚えた古い項目が一覧より優先されるので、覚え直さないと、変えた名前・見せるかが画面で元に戻る
   */
  function savedColumn(list: ScheduleItemDto[], column: number) {
    for (const i of list) if (i.column === column) saved(i);
  }

  /** 列の名前を変える（"" は名前なし。その列の項目をまとめて）。先に画面を変え、保存できたらサーバの内容にする */
  async function renameColumn(column: number, name: string) {
    setItems((list) =>
      list?.map((i) => {
        if (i.roundId || i.column !== column) return i;
        const { columnName: _, ...rest } = i;
        return name ? { ...rest, columnName: name } : rest;
      }),
    );
    try {
      const res = await api<ScheduleResponse>("PUT", `/admin/schedule/columns/${column}`, {
        name,
      } satisfies ScheduleColumnRequest);
      savedColumn(res.items, column);
      setItems(merge(allItemsOf(res)));
    } catch (e) {
      alert(errorMessage(e));
      await load();
    }
  }

  /**
   * 列の項目をまとめて削除する（間違って取り込んだ列を消すときなど）。確かめてから消し、サーバの内容にする。
   * サーバへは確認で件数を見せた項目を送り、その項目だけを消してもらう（サーバの一覧は保存の直後に遅れて、列の中身が画面とずれることがあるため）
   */
  async function deleteColumn(column: number) {
    const targets = list.filter((i) => i.column === column);
    if (targets.length === 0) return;
    const name = scheduleColumnName(targets, column);
    if (
      !(await confirmDialog(
        tr(
          `${name ? `列「${name}」` : `列 ${column + 1} `}の項目（${targets.length} 件）をすべて削除します。よろしいですか？`,
          `Delete all ${targets.length === 1 ? "1 item" : `${targets.length} items`} in ${name ? `column “${name}”` : `column ${column + 1}`}?`,
        ),
      ))
    )
      return;
    try {
      const res = await api<ScheduleResponse>("DELETE", `/admin/schedule/columns/${column}`, {
        itemIds: targets.map((i) => i.itemId),
      });
      for (const i of targets) removed(i.itemId);
      setItems(merge(allItemsOf(res)));
    } catch (e) {
      alert(errorMessage(e));
      await load();
    }
  }

  // 見せる時間帯は、項目（ラウンドの列の項目も）の前後に 1 時間の余白を取り、時間の区切りにそろえる
  const all = items ?? [];
  const first = all.length ? Math.min(...all.map((i) => i.startMinute)) : DEFAULT_RANGE.start;
  const last = all.length ? Math.max(...all.map((i) => i.startMinute + i.durationMinutes)) : DEFAULT_RANGE.end;
  const rangeStart = clamp(Math.floor((first - 60) / 60) * 60 - extra.before, 0, DAY_MINUTES);
  const rangeEnd = clamp(Math.ceil((last + 60) / 60) * 60 + extra.after, rangeStart + 60, DAY_MINUTES);
  const hours: number[] = [];
  for (let m = rangeStart; m <= rangeEnd; m += 60) hours.push(m);

  /**
   * ドラッグで動かした後の時刻と長さ。見えている時間軸の外には出さない（外へ動かしたいときは時間軸を広げる）。
   * ドラッグ中の表示と、離したときに保存する値の両方に使う
   */
  function moved(item: ScheduleItemDto, d: Drag): ScheduleItemDto {
    if (d.itemId !== item.itemId || !d.moved) return item;
    const delta = snap(d.dy / d.pxPerMinute);
    if (d.mode === "move" && item.roundId) {
      // ラウンドの列の項目は、上下（開始時刻）だけ動かす（ふつうの列とは行き来しない。#388）
      return { ...item, startMinute: clamp(item.startMinute + delta, rangeStart, rangeEnd - item.durationMinutes) };
    }
    if (d.mode === "move") {
      // 横は、指・ポインタがどの列の上にあるかで決める（列を超えて動かせる）
      // 動かしている間は右に空いた列を 1 つ見せ、そこに置くと新しい列になる
      const slots = columnCount + 1;
      const column = clamp(Math.floor(((d.x - d.gridLeft) / d.gridWidth) * slots), 0, slots - 1);
      return {
        ...item,
        startMinute: clamp(item.startMinute + delta, rangeStart, rangeEnd - item.durationMinutes),
        column,
      };
    }
    return { ...item, durationMinutes: clamp(item.durationMinutes + delta, SNAP, rangeEnd - item.startMinute) };
  }
  const columnCount = Math.max(1, ...list.map((i) => i.column + 1));
  // ドラッグ中は、離したときと同じ決まりで列を決めて見せる（重なれば右に列が足される）
  const shownList = drag?.moved
    ? arranged(
        list.map((i) => moved(i, drag)),
        drag.itemId,
      )
    : list;
  const shownRoundList = drag?.moved ? roundList.map((i) => moved(i, drag)) : roundList;
  // 動かしている間は、新しい列を作れるよう右に空いた列を 1 つ足して見せる（ラウンドの列の項目を動かすときは足さない）
  const draggingRound = roundList.some((i) => i.itemId === drag?.itemId);
  const dragSlots = drag?.moved && drag.mode === "move" && !draggingRound ? columnCount + 1 : 0;
  const shownColumns = Math.max(1, dragSlots, ...shownList.map((i) => i.column + 1));
  /** 列ごとに参加者に見せないか（項目の無い列は undefined） */
  const columnHidden = Array.from({ length: shownColumns }, (_, c) => {
    const inColumn = shownList.filter((i) => i.column === c);
    return inColumn.length === 0 ? undefined : inColumn.some((i) => i.hidden);
  });

  /** 項目を開く。ラウンドを紐づけた項目はラウンドの操作を開き（ロック中も開ける）、ほかはロック中でなければ編集する */
  function open(item: ScheduleItemDto) {
    if (item.roundId) setOperating(item);
    else if (!locked) setEditing(editingOf(item));
  }

  function onBlockPointerDown(e: ReactPointerEvent<HTMLElement>, item: ScheduleItemDto, mode: Drag["mode"]) {
    if (e.button !== 0 || drag || locked) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const grid = e.currentTarget.closest(".schedule-grid")?.getBoundingClientRect();
    setDrag({
      pointerId: e.pointerId,
      itemId: item.itemId,
      mode,
      startY: e.clientY,
      dy: 0,
      startX: e.clientX,
      x: e.clientX,
      gridLeft: grid?.left ?? 0,
      gridWidth: grid?.width || 1,
      pxPerMinute,
      moved: false,
    });
  }

  /** ドラッグとみなすか（縦・横のどちらかに少し動いたら） */
  const isMoved = (d: Drag, dy: number, x: number) =>
    d.moved || Math.abs(dy) >= DRAG_THRESHOLD || (d.mode === "move" && Math.abs(x - d.startX) >= DRAG_THRESHOLD);

  function onBlockPointerMove(e: ReactPointerEvent<HTMLElement>) {
    if (drag?.pointerId !== e.pointerId) return;
    const dy = e.clientY - drag.startY;
    setDrag({ ...drag, dy, x: e.clientX, moved: isMoved(drag, dy, e.clientX) });
  }

  function onBlockPointerUp(e: ReactPointerEvent<HTMLElement>, item: ScheduleItemDto) {
    if (drag?.pointerId !== e.pointerId) return;
    const dy = e.clientY - drag.startY;
    const finished = { ...drag, dy, x: e.clientX, moved: isMoved(drag, dy, e.clientX) };
    setDrag(undefined);
    if (!finished.moved) {
      // 動かさずに離したら開く（ラウンドを紐づけた項目はラウンドの操作、ほかは編集）
      open(item);
      return;
    }
    const next = moved(item, finished);
    if (
      next.startMinute !== item.startMinute ||
      next.durationMinutes !== item.durationMinutes ||
      next.column !== item.column
    ) {
      void saveMove(next);
    }
  }

  // 空いている所を押して（指なら軽く触れて）離したら、その時刻に新しい項目を作る。スクロールしたときは作らない
  // ラウンドの列（round）を押したら、ラウンドの項目を作る（#388）
  const [press, setPress] = useState<{
    pointerId: number;
    y: number;
    minute: number;
    column: number;
    round: boolean;
  }>();
  function onGridPointerDown(e: ReactPointerEvent<HTMLDivElement>, round = false) {
    if (e.button !== 0 || e.target !== e.currentTarget || locked) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const top = rect.top;
    const column = round
      ? 0
      : clamp(Math.floor(((e.clientX - rect.left) / (rect.width || 1)) * columnCount), 0, columnCount - 1);
    const minute = clamp(
      Math.floor((rangeStart + (e.clientY - top) / pxPerMinute) / SNAP) * SNAP,
      0,
      DAY_MINUTES - SNAP,
    );
    setPress({ pointerId: e.pointerId, y: e.clientY, minute, column, round });
  }
  function onGridPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    if (press?.pointerId !== e.pointerId) return;
    setPress(undefined);
    if (Math.abs(e.clientY - press.y) >= DRAG_THRESHOLD) return;
    setEditing({
      startMinute: press.minute,
      durationMinutes: Math.min(NEW_DURATION, DAY_MINUTES - press.minute),
      ...(press.round ? { round: true } : { column: press.column }),
    });
  }

  /** 項目のブロック。left・width は置く所（ふつうの列は列の位置、ラウンドの列は列いっぱい） */
  function renderBlock(shown: ScheduleItemDto, left: string, width: string) {
    const item = all.find((i) => i.itemId === shown.itemId)!;
    const round = item.roundId ? rounds.find((r) => r.roundId === item.roundId) : undefined;
    const height = shown.durationMinutes * pxPerMinute;
    return (
      <button
        type="button"
        key={item.itemId}
        className={`schedule-block${scheduleColorClass(shown.color)}${shown.hidden && !item.roundId ? " hidden-item" : ""}${drag?.itemId === item.itemId && drag.moved ? " dragging" : ""}${height < 24 ? " tiny" : height < 44 ? " short" : ""}`}
        style={{ top: (shown.startMinute - rangeStart) * pxPerMinute, height, left, width }}
        aria-label={`${formatScheduleRange(shown)} ${round?.name ?? item.title}${shown.hidden && !item.roundId ? t("（参加者に見せない）", " (hidden from participants)") : ""}${item.roundId ? t("（押すとラウンドの操作）", " (click to run the round)") : locked ? t("（ロック中）", " (locked)") : t("（押すと編集）", " (click to edit)")}`}
        onPointerDown={(e) => onBlockPointerDown(e, item, "move")}
        onPointerMove={onBlockPointerMove}
        onPointerUp={(e) => onBlockPointerUp(e, item)}
        onPointerCancel={() => setDrag(undefined)}
        onLostPointerCapture={() => setDrag(undefined)}
        // ロック中は押して動かせないので、ラウンドの操作はクリックで開く（ロックを外しているときは離したときに開く）
        onClick={() => locked && item.roundId && setOperating(item)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            open(item);
          }
        }}
      >
        <span className="schedule-block-time">{formatScheduleRange(shown)}</span>
        {/* ラウンドの列の項目は、今のラウンドの名前と状態を出す（ラウンドが見つからなければ、保存したタイトルも出す） */}
        {(!item.roundId || !round) && <span className="schedule-block-title">{item.title}</span>}
        {item.roundId && <BlockRoundStatus round={round} games={games} />}
        {/* 下の端の持ち手の分を空ける */}
        <ScheduleBlockDetail detail={item.detail} height={height} reserved={8} />
        {/* 下の端をドラッグすると長さが変わる。短い項目には出さない（RESIZE_MIN_DURATION） */}
        {shown.durationMinutes >= RESIZE_MIN_DURATION && !locked && (
          <span
            className="schedule-resize"
            aria-hidden="true"
            onPointerDown={(e) => onBlockPointerDown(e, item, "resize")}
          />
        )}
      </button>
    );
  }

  return (
    <section className="admin-schedule">
      <PageTitle en="Schedule" ja="スケジュール">
        <div className="title-actions">
          <label className="schedule-date">
            {t("日付", "Date")}
            <input type="date" value={date} onChange={(e) => void saveDate(e.target.value)} disabled={locked} />
          </label>
          <div className="schedule-lock">
            <SwitchField
              label={t("ロック", "Lock")}
              checked={locked}
              disabled={!items || lockBusy}
              onChange={(v) => void toggleLock(v)}
            />
          </div>
          <button type="button" onClick={() => setPreviewing(true)} disabled={!items}>
            {t("プレビュー", "Preview")}
          </button>
          <button
            type="button"
            className="primary"
            disabled={locked}
            onClick={() => {
              // ふつうの列の項目を、いちばん遅く終わるふつうの項目の後ろに作る（ラウンドの列の項目は数えない）
              const lastEnd = Math.max(...list.map((i) => i.startMinute + i.durationMinutes));
              const start = list.length ? Math.min(lastEnd, DAY_MINUTES - NEW_DURATION) : DEFAULT_RANGE.start + 60;
              setEditing({ startMinute: start, durationMinutes: NEW_DURATION });
            }}
          >
            {t("項目を追加", "Add item")}
          </button>
        </div>
      </PageTitle>
      <p className="muted small">
        {t(
          "空いている所を押すと、その時刻・列に項目を作ります。項目を上下にドラッグすると開始時刻、左右にドラッグすると列、下の端をドラッグすると長さが変わります（5 分刻み。10 分以下の項目の長さは編集で変えます）。同じ列で時間が重なると、すぐ右に列を足して移し、何もない列は消えます。項目を押すと編集できます。列の上の「列 N」（名前）を押すと、列に名前を付けられます（参加者のスケジュールにも出ます）。その下のボタンで、列ごとに参加者に見せるかを切り替えられます（見せない列は斜線。項目は置いた列の名前と見せるかに合わせます）。横の「×」で、その列の項目をまとめて削除できます（間違って取り込んだ列を消すときなど）。スケジュール全体を参加者に見せるかは Setting で決めます。左端の「ラウンド（管理者用）」の列は、進行に使うラウンドの項目を置く所で、参加者には出ません。空いている所を押してラウンドを選ぶと項目ができ、項目を押すとラウンドの開始・終了などができます（ロック中もできます）。ラウンドの項目どうしは時間を重ねられません。",
          "Click an empty spot to add an item at that time and column. Drag an item up/down to change its start time, left/right to change its column, and its bottom edge to change its length (in 5-minute steps; change items of 10 minutes or less in the editor). When items overlap in a column, the item moves to a new column right next to it, and empty columns disappear. Click an item to edit it. Click “Column N” (or its name) above a column to name it (participants see the name too). Use the buttons below it to show or hide each column for participants (hidden columns are striped; an item follows the name and visibility of the column it’s placed in). The “×” next to it deletes all items in that column (for example, a column imported by mistake). Whether participants see the schedule at all is set in Setting. The “Rounds (organizers)” column on the left holds the rounds you run, and participants never see it. Click an empty spot there and choose a round to add one; click it to start or end the round (even while locked). Round items can’t overlap.",
        )}
      </p>
      {locked && (
        <p className="schedule-locked" role="status">
          {t(
            "🔒 ロック中です。項目・列・日付は変えられません（ほかの幹事の画面も同じです）。変えるときは「ロック」を外してください。",
            "🔒 Locked. Items, columns, and the date can’t be changed (on other organizers’ screens too). Turn off “Lock” to make changes.",
          )}
        </p>
      )}
      {error && <p className="error">{error}</p>}
      {!items && !error && <p className="muted">{t("読み込み中…", "Loading…")}</p>}
      {items && (
        <>
          <button
            type="button"
            className="link schedule-extend"
            onClick={() => setExtra((x) => ({ ...x, before: x.before + 60 }))}
            disabled={rangeStart === 0}
          >
            {t("↑ 前に 1 時間広げる", "↑ Show 1 more hour before")}
          </button>
          <div className="schedule-heads">
            {/* ラウンドの列（管理者用。項目が無くてもいつも出し、参加者には出さない。#388） */}
            <div className="schedule-round-head">
              {t("🎯 ラウンド", "🎯 Rounds")}
              <span className="schedule-round-head-note">{t("（管理者用）", " (organizers)")}</span>
            </div>
            <div className="schedule-column-heads" style={{ gridTemplateColumns: `repeat(${shownColumns}, 1fr)` }}>
              {columnHidden.map((hidden, c) =>
                hidden === undefined ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: 列の番号そのもの
                  <span key={c} />
                ) : (
                  // biome-ignore lint/suspicious/noArrayIndexKey: 列の番号そのもの
                  <div key={c} className="schedule-column-head">
                    <button
                      type="button"
                      className={`schedule-column-name${scheduleColumnName(shownList, c) ? "" : " unnamed"}`}
                      aria-label={t(
                        `${columnLabel(shownList, c, t)}（押すと列の名前を変える）`,
                        `${columnLabel(shownList, c, t)} (click to rename the column)`,
                      )}
                      title={t("列の名前を変える", "Rename the column")}
                      disabled={drag?.moved || locked}
                      onClick={() =>
                        setNaming({ column: c, itemIds: list.filter((i) => i.column === c).map((i) => i.itemId) })
                      }
                    >
                      {columnLabel(shownList, c, t)}
                    </button>
                    <button
                      type="button"
                      className={`schedule-column-toggle${hidden ? " off" : ""}`}
                      aria-pressed={!hidden}
                      aria-label={t(
                        `${columnLabel(shownList, c, t)} を参加者に見せる`,
                        `Show ${columnLabel(shownList, c, t)} to participants`,
                      )}
                      title={
                        hidden
                          ? t("参加者に見せていません（押すと見せる）", "Hidden from participants (click to show)")
                          : t("参加者に見せています（押すと見せない）", "Shown to participants (click to hide)")
                      }
                      disabled={drag?.moved || locked}
                      onClick={() => void toggleColumn(c, !hidden)}
                    >
                      {hidden ? t("見せない", "Hidden") : t("見せる", "Shown")}
                    </button>
                    <button
                      type="button"
                      className="schedule-column-delete"
                      aria-label={t(
                        `${columnLabel(shownList, c, t)} の項目をすべて削除`,
                        `Delete all items in ${columnLabel(shownList, c, t)}`,
                      )}
                      title={t("この列の項目をすべて削除", "Delete all items in this column")}
                      disabled={drag?.moved || locked}
                      onClick={() => void deleteColumn(c)}
                    >
                      ×
                    </button>
                  </div>
                ),
              )}
            </div>
          </div>
          <div className="schedule-timeline">
            <div className="schedule-hours" aria-hidden="true">
              {hours.map((m) => (
                <span key={m} className="schedule-hour" style={{ top: (m - rangeStart) * pxPerMinute }}>
                  {formatMinute(m)}
                </span>
              ))}
            </div>
            <div
              className="schedule-grid schedule-round-lane"
              style={{
                height: (rangeEnd - rangeStart) * pxPerMinute,
                backgroundSize: `100% ${30 * pxPerMinute}px, auto`,
              }}
              onPointerDown={(e) => onGridPointerDown(e, true)}
              onPointerUp={onGridPointerUp}
              onPointerCancel={() => setPress(undefined)}
            >
              {shownRoundList.map((shown) => renderBlock(shown, "0", "calc(100% - 4px)"))}
            </div>
            <div
              className="schedule-grid"
              style={{
                height: (rangeEnd - rangeStart) * pxPerMinute,
                backgroundSize: `100% ${30 * pxPerMinute}px`,
              }}
              onPointerDown={onGridPointerDown}
              onPointerUp={onGridPointerUp}
              onPointerCancel={() => setPress(undefined)}
            >
              {columnHidden.map(
                (hidden, c) =>
                  hidden && (
                    <span
                      // biome-ignore lint/suspicious/noArrayIndexKey: 列の番号そのもの
                      key={c}
                      className="schedule-column-shade"
                      aria-hidden="true"
                      style={{ left: `${(c / shownColumns) * 100}%`, width: `${100 / shownColumns}%` }}
                    />
                  ),
              )}
              {shownList.map((shown) =>
                renderBlock(shown, `${(shown.column / shownColumns) * 100}%`, `calc(${100 / shownColumns}% - 4px)`),
              )}
            </div>
          </div>
          <button
            type="button"
            className="link schedule-extend"
            onClick={() => setExtra((x) => ({ ...x, after: x.after + 60 }))}
            disabled={rangeEnd === DAY_MINUTES}
          >
            {t("↓ 後ろに 1 時間広げる", "↓ Show 1 more hour after")}
          </button>
          {all.length === 0 && <p className="muted">{t("まだ項目がありません。", "No items yet.")}</p>}
        </>
      )}
      {previewing && items && <SchedulePreviewDialog items={list} date={date} onClose={() => setPreviewing(false)} />}
      {naming && (
        <ColumnNameDialog
          column={naming.column}
          name={scheduleColumnName(list, naming.column) ?? ""}
          onClose={() => setNaming(undefined)}
          onSave={(name) => {
            setNaming(undefined);
            // 開いている間に読み直して列が詰まっていたら、開いたときの項目が今ある列に付ける
            const column = list.find((i) => naming.itemIds.includes(i.itemId))?.column;
            if (column !== undefined) void renameColumn(column, name);
          }}
        />
      )}
      {operating && (
        <ScheduleRoundDialog
          item={all.find((i) => i.itemId === operating.itemId) ?? operating}
          round={rounds.find((r) => r.roundId === operating.roundId)}
          games={games}
          hasOpen={games.some((g) => g.status === "open") || rounds.some((r) => r.status === "open")}
          locked={locked}
          onClose={() => setOperating(undefined)}
          onEdit={(item) => {
            setOperating(undefined);
            setEditing(editingOf(item));
          }}
          onSaved={(round) => {
            roundsFresh.saved(round);
            setRounds((prev) => roundsFresh.merge(prev));
          }}
          onChanged={load}
        />
      )}
      {editing && (
        <ScheduleItemDialog
          editing={editing}
          rounds={rounds}
          onClose={() => setEditing(undefined)}
          onSaved={(change) => {
            setEditing(undefined);
            if ("deleted" in change) removed(change.deleted);
            else saved(change.item);
            setItems(apply);
            void load();
          }}
        />
      )}
    </section>
  );
}

const itemIdOf = (item: ScheduleItemDto) => item.itemId;
/** 項目を直すときの編集中の状態（ラウンドを持つ項目は、ラウンドの列の項目として直す） */
const editingOf = (item: ScheduleItemDto): Editing => ({
  item,
  startMinute: item.startMinute,
  durationMinutes: item.durationMinutes,
  ...(item.roundId ? { round: true } : {}),
});
const roundIdOf = (round: RoundDto) => round.roundId;

/** 列の名前を入れるダイアログ。空にすると名前を消す */
function ColumnNameDialog(props: {
  column: number;
  name: string;
  onClose: () => void;
  onSave: (name: string) => void;
}) {
  const t = useT();
  const [name, setName] = useState(props.name);
  const title = t(`列 ${props.column + 1} の名前`, `Name of column ${props.column + 1}`);
  return (
    <Modal className="dialog" label={title} onClose={props.onClose}>
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          props.onSave(name.trim());
        }}
      >
        <h2>{title}</h2>
        <label className="field">
          <span>{t("名前（任意）", "Name (optional)")}</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={SCHEDULE_COLUMN_NAME_MAX_LENGTH}
            placeholder={t("例: メイン会場", "e.g. Main hall")}
            data-autofocus
          />
          <span className="muted small">
            {t(
              "参加者のスケジュールでも、列の上に出ます。空にすると名前を消します。",
              "Participants see it above the column too. Leave it empty to remove the name.",
            )}
          </span>
        </label>
        <div className="buttons">
          <button type="button" onClick={props.onClose}>
            {t("キャンセル", "Cancel")}
          </button>
          <button type="submit" className="primary">
            {t("保存", "Save")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ScheduleItemDialog(props: {
  editing: Editing;
  /** ラウンドの列の項目に選べるラウンド（#381・#388） */
  rounds: RoundDto[];
  onClose: () => void;
  /** 保存した項目か、削除した項目の ID */
  onSaved: (change: { item: ScheduleItemDto } | { deleted: string }) => void;
}) {
  const t = useT();
  const { item } = props.editing;
  /** ラウンドの列の項目か（タイトルの代わりにラウンドを選ぶ。#388） */
  const isRound = props.editing.round === true;
  const [title, setTitle] = useState(item?.title ?? "");
  const [detail, setDetail] = useState(item?.detail ?? "");
  const [startMinute, setStartMinute] = useState(props.editing.startMinute);
  const [durationMinutes, setDurationMinutes] = useState(props.editing.durationMinutes);
  /** "" は標準（テーマの色） */
  const [color, setColor] = useState<ScheduleColor | "">(item?.color ?? "");
  /** 紐づけるラウンド（ラウンドの列の項目だけ）。"" はまだ選んでいない */
  const [roundId, setRoundId] = useState(item?.roundId ?? "");
  const round = props.rounds.find((r) => r.roundId === roundId);
  /** 紐づけたラウンドが見つからない（消した）。選び直すか、項目を削除する */
  const roundMissing = isRound && roundId !== "" && !round;
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  const end = startMinute + durationMinutes;
  const problem =
    durationMinutes < SCHEDULE_MIN_DURATION
      ? t(
          `長さは ${SCHEDULE_MIN_DURATION} 分以上にしてください。`,
          `The length must be at least ${SCHEDULE_MIN_DURATION} minutes.`,
        )
      : end > DAY_MINUTES
        ? t("終わりの時刻が 24:00 を越えています。", "It ends after 24:00.")
        : isRound && roundId === ""
          ? t("ラウンドを選んでください。", "Choose a round.")
          : undefined;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (problem) return;
    setSaving(true);
    setError(undefined);
    // 新しく作るときは押した所の列に置く。直すときは列を送らない（今の列のまま）
    // 色は "" を送ると標準に戻る
    const body: ScheduleItemRequest = isRound
      ? {
          // ラウンドの列の項目は、選んだラウンドの名前をタイトルにする（見つからなければ今のタイトルのまま）。
          // ラウンドは変えたときだけ送る（消したラウンドに紐づいたまま、時刻などを直せるように）
          title: round?.name ?? title,
          detail,
          startMinute,
          durationMinutes,
          color,
          ...(roundId !== item?.roundId ? { roundId } : {}),
        }
      : { title, detail, startMinute, durationMinutes, column: props.editing.column, color };
    try {
      const res = item
        ? await api<ScheduleItemResponse>("PUT", `/admin/schedule/${item.itemId}`, body)
        : await api<ScheduleItemResponse>("POST", "/admin/schedule", body);
      props.onSaved({ item: res.item });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (
      !item ||
      !(await confirmDialog(tr(`「${item.title}」を削除します。よろしいですか？`, `Delete “${item.title}”?`)))
    )
      return;
    setSaving(true);
    try {
      await api("DELETE", `/admin/schedule/${item.itemId}`);
      props.onSaved({ deleted: item.itemId });
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  }

  return (
    <Modal
      className="dialog schedule-dialog"
      label={item ? t("項目の編集", "Edit item") : t("項目を追加", "Add item")}
      onClose={props.onClose}
      closable={!saving}
    >
      <form className="card" onSubmit={onSubmit}>
        <h2>{item ? t("項目の編集", "Edit item") : t("項目を追加", "Add item")}</h2>
        {isRound ? (
          <fieldset className="schedule-durations schedule-rounds">
            <legend>{t("ラウンド", "Round")}</legend>
            {props.rounds.map((r) => (
              <button
                key={r.roundId}
                type="button"
                className={roundId === r.roundId ? "on" : undefined}
                aria-pressed={roundId === r.roundId}
                onClick={() => setRoundId(r.roundId)}
              >
                {r.name}
                <span className="schedule-round-choice-state">（{t(...ROUND_STATUS_LABEL[r.status])}）</span>
              </button>
            ))}
            {props.rounds.length === 0 && (
              <p className="muted small">
                {t(
                  "ラウンドがありません。先に Game の画面でラウンドを作ってください。",
                  "There are no rounds yet. Create one on the Game screen first.",
                )}
              </p>
            )}
            {roundMissing && (
              <p className="error small">
                {t(
                  "紐づけたラウンドが見つかりません（削除された可能性があります）。ラウンドを選び直すか、項目を削除してください。",
                  "The linked round wasn’t found (it may have been deleted). Choose another round or delete the item.",
                )}
              </p>
            )}
            <p className="muted small schedule-rounds-note">
              {t(
                "ブロックを押すと、ラウンドの開始・終了などができます（ロック中もできます）。参加者には出ません。",
                "Click the block to start or end the round (even while locked). Participants don’t see it.",
              )}
            </p>
          </fieldset>
        ) : (
          <label className="field">
            <span>{t("タイトル", "Title")}</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={SCHEDULE_TITLE_MAX_LENGTH}
              required
              data-autofocus
            />
          </label>
        )}
        <div className="schedule-time-fields">
          <label className="field">
            <span>{t("開始", "Start")}</span>
            <input
              type="time"
              step={SNAP * 60}
              value={toTimeValue(startMinute)}
              onChange={(e) => {
                const minute = fromTimeValue(e.target.value);
                if (minute !== undefined) setStartMinute(minute);
              }}
              required
            />
          </label>
          <span className="schedule-time-end muted">〜 {formatMinute(end)}</span>
        </div>
        <fieldset className="schedule-durations">
          <legend>{t("長さ", "Length")}</legend>
          {DURATION_CHOICES.map((m) => (
            <button
              key={m}
              type="button"
              className={durationMinutes === m ? "on" : undefined}
              aria-pressed={durationMinutes === m}
              onClick={() => setDurationMinutes(m)}
              disabled={startMinute + m > DAY_MINUTES}
            >
              {m < 60
                ? t(`${m} 分`, `${m} min`)
                : m % 60 === 0
                  ? t(`${m / 60} 時間`, `${m / 60} h`)
                  : t(`${Math.floor(m / 60)} 時間 ${m % 60} 分`, `${Math.floor(m / 60)} h ${m % 60} min`)}
            </button>
          ))}
          <label className="schedule-duration-custom">
            <input
              type="number"
              className="schedule-duration-input"
              min={SCHEDULE_MIN_DURATION}
              max={DAY_MINUTES}
              step={SNAP}
              value={durationMinutes}
              onChange={(e) => setDurationMinutes(Number(e.target.value))}
              aria-label={t("長さ（分）", "Length (minutes)")}
            />
            {t("分", "min")}
          </label>
        </fieldset>
        <fieldset className="schedule-durations schedule-colors">
          <legend>{t("色", "Color")}</legend>
          {(["", ...SCHEDULE_COLORS] as const).map((c) => (
            <button
              key={c || "default"}
              type="button"
              className={color === c ? "on" : undefined}
              aria-pressed={color === c}
              aria-label={c ? t(...SCHEDULE_COLOR_LABELS[c]) : t("標準", "Default")}
              title={c ? t(...SCHEDULE_COLOR_LABELS[c]) : t("標準", "Default")}
              onClick={() => setColor(c)}
            >
              <span className={`schedule-swatch${scheduleColorClass(c)}`} aria-hidden="true" />
            </button>
          ))}
        </fieldset>
        <label className="field">
          <span>{t("詳細（任意）", "Details (optional)")}</span>
          <textarea
            value={detail}
            onChange={(e) => setDetail(e.target.value)}
            maxLength={SCHEDULE_DETAIL_MAX_LENGTH}
            rows={3}
          />
        </label>
        {problem && <p className="error">{problem}</p>}
        {error && <p className="error">{error}</p>}
        <div className="buttons">
          {item && (
            <button type="button" className="danger schedule-delete" onClick={remove} disabled={saving}>
              {t("削除", "Delete")}
            </button>
          )}
          <button type="button" onClick={props.onClose} disabled={saving}>
            {t("キャンセル", "Cancel")}
          </button>
          <button type="submit" className="primary" disabled={saving || problem !== undefined}>
            {saving ? t("保存中…", "Saving…") : t("保存", "Save")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** 0:00 からの分を <input type="time"> の値（HH:MM）にする */
function toTimeValue(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

function fromTimeValue(value: string): number | undefined {
  const m = /^(\d{2}):(\d{2})/.exec(value);
  return m ? Number(m[1]) * 60 + Number(m[2]) : undefined;
}
