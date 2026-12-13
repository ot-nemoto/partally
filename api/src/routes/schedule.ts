import {
  arrangeScheduleColumns,
  placedScheduleColumnName,
  placedScheduleHidden,
  SCHEDULE_COLUMNS_MAX,
  type ScheduleLockResponse,
  scheduleColumnDeleteRequestSchema,
  scheduleColumnRequestSchema,
  scheduleItemRequestSchema,
  scheduleLockRequestSchema,
  visibleSchedule,
} from "@partally/shared";
import type { Context, Hono } from "hono";
import { sortSchedule, toScheduleItemDto } from "../dto.js";
import { type Env, fail, parseBody } from "../http.js";
import { NotFoundError, type ScheduleItemRecord, type ScheduleLayoutChange } from "../repository.js";
import type { AppContext } from "./context.js";

/** ロック中にスケジュールを変えようとしたときの理由 */
export const SCHEDULE_LOCKED_MESSAGE =
  "スケジュールはロック中です。変えるときは、スケジュールの画面でロックを外してください";

/** ラウンドの列の項目の時間が、ほかのラウンドの項目と重なったときの理由（#388） */
export const ROUND_ITEM_OVERLAP_MESSAGE = "ほかのラウンドの項目と時間が重なっています。時間をずらしてください";

/** ラウンドの列の項目か（ラウンドを紐づけた項目。#388） */
const isRoundItem = (item: { roundId?: string }) => item.roundId !== undefined;

/**
 * 管理画面の一覧。ふつうの列の項目（items）と、ラウンドの列の項目（roundItems。列は 0、参加者に見せない）に分ける。
 * 書き出し・取り込み・列の操作は items だけを使う（#388）
 */
function adminScheduleLists(listed: ScheduleItemRecord[]) {
  return {
    items: sortSchedule(listed.filter((i) => !isRoundItem(i))),
    roundItems: sortSchedule(listed.filter(isRoundItem)).map((i) => ({ ...i, column: 0, hidden: true })),
  };
}

/** ラウンドの列の項目の応答の形（列は 0、参加者に見せない、列の名前は持たない） */
function roundItemDto(item: ScheduleItemRecord) {
  const { columnName: _, ...rest } = toScheduleItemDto(item, 0);
  return { ...rest, hidden: true };
}

const overlaps = (a: ScheduleItemRecord, b: { startMinute: number; durationMinutes: number }) =>
  a.startMinute < b.startMinute + b.durationMinutes && b.startMinute < a.startMinute + a.durationMinutes;

export function registerScheduleRoutes(app: Hono<Env>, ctx: AppContext) {
  const { repo, now, newId, requireUser } = ctx;

  /**
   * 項目を作った・直した・消した後に、列と見せるか・列の名前を決め直して保存する。
   * - 列（arrangeScheduleColumns）: placed（作った・直した項目）が同じ列のほかの項目と重なれば、すぐ右に列を足して移し、何もない列は詰める
   * - 見せるか（placedScheduleHidden）・列の名前（placedScheduleColumnName）: placed を置いた列にほかの項目があれば、その列に合わせる
   * 一覧の索引は結果整合で、直前に書いた項目がまだ出ないことがあるので、書いた項目は手で入れ替え、消した項目は除く。
   * 決めた列（項目ごと）と、見せるか・列の名前を決め直した placed を返す
   */
  async function settleLayout(change: { placed?: ScheduleItemRecord; removedIds?: string[] }) {
    const all = await repo.listScheduleItems();
    const removed = new Set(change.removedIds);
    // ラウンドの列の項目は、ふつうの列の並べ方に入れない（#388）
    const roundItems = all.filter((i) => isRoundItem(i) && !removed.has(i.itemId));
    const listed = all.filter((i) => !isRoundItem(i));
    const others = listed.filter((i) => i.itemId !== change.placed?.itemId && !removed.has(i.itemId));
    const items = change.placed ? [...others, change.placed] : others;
    const columns = arrangeScheduleColumns(items, change.placed?.itemId);
    const hidden = change.placed && placedScheduleHidden(items, change.placed.itemId);
    const columnName = change.placed && placedScheduleColumnName(items, change.placed.itemId);
    const changes: ScheduleLayoutChange[] = [];
    for (const i of items) {
      const column = columns.get(i.itemId)!;
      const hiddenChanged = i === change.placed && hidden !== (i.hidden === true);
      const nameChanged = i === change.placed && columnName !== (i.columnName || undefined);
      if (i.column === column && !hiddenChanged && !nameChanged) continue;
      changes.push({
        itemId: i.itemId,
        ...(i.column === column ? {} : { column }),
        ...(hiddenChanged ? { hidden } : {}),
        ...(nameChanged ? { columnName: columnName ?? "" } : {}),
      });
    }
    if (changes.length > 0) await repo.setScheduleLayout(changes);
    const placed = change.placed && { ...change.placed, hidden };
    if (placed) {
      if (columnName) placed.columnName = columnName;
      else delete placed.columnName;
    }
    return { items, columns, placed, roundItems };
  }

  // 参加者に見せるスケジュール。見せない設定のときは無いものとして扱う
  app.get("/schedule", requireUser, async (c) => {
    const settings = await repo.getSettings();
    if (!settings.scheduleVisible) return fail(c, 404, "not_found");
    // 見せない列の項目は出さず、残った列を詰める。ラウンドの列の項目は幹事の画面だけで使うので返さない（#388）
    const listed = (await repo.listScheduleItems()).filter((i) => !isRoundItem(i));
    const items = visibleSchedule(sortSchedule(listed));
    return c.json({ items, date: settings.scheduleDate });
  });

  app.get("/admin/schedule", async (c) => {
    const [items, settings, locked] = await Promise.all([
      repo.listScheduleItems(),
      repo.getSettings(),
      repo.getScheduleLocked(),
    ]);
    return c.json({ ...adminScheduleLists(items), date: settings.scheduleDate, locked });
  });

  // ロックの切り替え（#379）。ロック中は、下の項目・列の変更をすべて断る（ほかの幹事の画面・データの取り込みからも）
  app.put("/admin/schedule/lock", async (c) => {
    const body = await parseBody(c, scheduleLockRequestSchema);
    if (!body.ok) return body.response;
    await repo.setScheduleLocked(body.data.locked, now().toISOString());
    return c.json({ locked: body.data.locked } satisfies ScheduleLockResponse);
  });
  app.on(["POST", "PUT", "DELETE"], ["/admin/schedule", "/admin/schedule/*"], async (c, next) => {
    if (c.req.path.endsWith("/admin/schedule/lock")) return next();
    if (await repo.getScheduleLocked()) return fail(c, 409, "invalid_state", SCHEDULE_LOCKED_MESSAGE);
    return next();
  });

  /** 紐づけるラウンドがあるか。無ければ 400 のレスポンス */
  const checkRound = async (c: Context, roundId: string | undefined) =>
    roundId && !(await repo.getRound(roundId))
      ? fail(c, 400, "bad_request", "紐づけるラウンドがありません。ラウンドの一覧を読み直してください")
      : undefined;

  /** ラウンドの列の項目（itemId 以外）と時間が重なるか。ラウンドは同時に 1 つしか開催できないので、重ねて置かない（#388） */
  const checkRoundOverlap = (
    c: Context,
    listed: ScheduleItemRecord[],
    item: { startMinute: number; durationMinutes: number },
    itemId?: string,
  ) =>
    listed.some((i) => i.itemId !== itemId && isRoundItem(i) && overlaps(i, item))
      ? fail(c, 409, "invalid_state", ROUND_ITEM_OVERLAP_MESSAGE)
      : undefined;

  app.post("/admin/schedule", async (c) => {
    const body = await parseBody(c, scheduleItemRequestSchema);
    if (!body.ok) return body.response;
    const problem = await checkRound(c, body.data.roundId);
    if (problem) return problem;
    const timestamp = now().toISOString();
    // 列を省いたら左端の列に置く（重なれば、すぐ右に列を足して移す）。色の "" は標準（色を持たない）、列の名前の "" は名前なし
    const { color, columnName, roundId, ...data } = body.data;
    if (roundId) {
      // ラウンドを紐づけた項目は、ラウンドの列に置く（ふつうの列の並べ方には入れない。列・見せるか・列の名前は持たない。#388）
      const overlap = checkRoundOverlap(c, await repo.listScheduleItems(), data);
      if (overlap) return overlap;
      const { column: _column, hidden: _hidden, ...times } = data;
      const item: ScheduleItemRecord = {
        itemId: newId(),
        ...times,
        ...(color ? { color } : {}),
        roundId,
        column: 0,
        hidden: true,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      await repo.createScheduleItem(item);
      return c.json({ item: roundItemDto(item) }, 201);
    }
    const item: ScheduleItemRecord = {
      itemId: newId(),
      ...data,
      ...(color ? { color } : {}),
      ...(columnName ? { columnName } : {}),
      column: body.data.column ?? 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await repo.createScheduleItem(item);
    const { columns, placed } = await settleLayout({ placed: item });
    return c.json({ item: toScheduleItemDto(placed!, columns.get(item.itemId) ?? 0) }, 201);
  });

  // 列を参加者に見せるか・列の名前。その列の項目をまとめて切り替える（列は今の並びでの番号）
  app.put("/admin/schedule/columns/:column", async (c) => {
    const column = Number(c.req.param("column"));
    if (!Number.isInteger(column) || column < 0 || column >= SCHEDULE_COLUMNS_MAX) return fail(c, 404, "not_found");
    const body = await parseBody(c, scheduleColumnRequestSchema);
    if (!body.ok) return body.response;
    const [all, settings] = await Promise.all([repo.listScheduleItems(), repo.getSettings()]);
    // ラウンドの列の項目は、列の番号に数えない（#388）
    const roundItems = all.filter(isRoundItem);
    const listed = all.filter((i) => !isRoundItem(i));
    const columns = arrangeScheduleColumns(listed);
    const targets = listed.filter((i) => columns.get(i.itemId) === column);
    if (targets.length === 0) return fail(c, 404, "not_found");
    // 列を持たない項目・列のずれた項目は、ついでに今の列を保存する（一部だけ保存すると、残った列を持たない項目の
    // 以前の並べ方が変わってしまう）
    const { hidden, name } = body.data;
    const changes: ScheduleLayoutChange[] = listed.flatMap((i) => {
      const at = columns.get(i.itemId)!;
      const target = at === column;
      if (!target && i.column === at) return [];
      return [
        {
          itemId: i.itemId,
          ...(i.column === at ? {} : { column: at }),
          ...(target && hidden !== undefined ? { hidden } : {}),
          ...(target && name !== undefined ? { columnName: name } : {}),
        },
      ];
    });
    await repo.setScheduleLayout(changes);
    const items = listed.map((i) => {
      if (columns.get(i.itemId) !== column) return i;
      const next = { ...i, ...(hidden === undefined ? {} : { hidden }) };
      if (name !== undefined) {
        if (name) next.columnName = name;
        else delete next.columnName;
      }
      return next;
    });
    return c.json({ ...adminScheduleLists([...items, ...roundItems]), date: settings.scheduleDate });
  });

  // 列の項目をまとめて削除する（間違って取り込んだ列を消すときなど）。消すのは、画面が確認で件数を見せた項目（itemIds）だけ。
  // 一覧の索引は結果整合で、保存の直後は列を決め直すと画面とずれる（確認していない項目を消してしまう）ので、サーバでは列から選び直さない。
  // 何もなくなった列を詰め、スケジュール全体を返す（列を見せるかの切り替えと同じ形）。送った項目がどれも無ければ 404
  app.delete("/admin/schedule/columns/:column", async (c) => {
    const column = Number(c.req.param("column"));
    if (!Number.isInteger(column) || column < 0 || column >= SCHEDULE_COLUMNS_MAX) return fail(c, 404, "not_found");
    const body = await parseBody(c, scheduleColumnDeleteRequestSchema);
    if (!body.ok) return body.response;
    const itemIds = [...new Set(body.data.itemIds)];
    let deleted = 0;
    for (const itemId of itemIds) {
      try {
        await repo.deleteScheduleItem(itemId);
        deleted++;
      } catch (e) {
        // ほかの画面で先に消された項目は、消えているとみなす
        if (!(e instanceof NotFoundError)) throw e;
      }
    }
    if (deleted === 0) return fail(c, 404, "not_found");
    const [{ items, roundItems }, settings] = await Promise.all([
      settleLayout({ removedIds: itemIds }),
      repo.getSettings(),
    ]);
    return c.json({ ...adminScheduleLists([...items, ...roundItems]), date: settings.scheduleDate });
  });

  app.put("/admin/schedule/:itemId", async (c) => {
    const body = await parseBody(c, scheduleItemRequestSchema);
    if (!body.ok) return body.response;
    const problem = await checkRound(c, body.data.roundId);
    if (problem) return problem;
    const itemId = c.req.param("itemId");
    // ふつうの列の項目とラウンドの列の項目は、行き来させない（#388）。どちらかは、一覧（作った直後の項目がまだ出ないことがある）
    // ではなく、1 件を読んで決める
    const current = await repo.getScheduleItem(itemId);
    if (!current) return fail(c, 404, "not_found");
    if (isRoundItem(current)) {
      const overlap = checkRoundOverlap(c, await repo.listScheduleItems(), body.data, itemId);
      if (overlap) return overlap;
      // ラウンドの列の項目は、列・見せるか・列の名前を持たない（送られても使わない）
      const { column: _column, hidden: _hidden, columnName: _name, ...changes } = body.data;
      try {
        const item = await repo.updateScheduleItem(itemId, changes, now().toISOString());
        return c.json({ item: roundItemDto(item) });
      } catch (e) {
        if (e instanceof NotFoundError) return fail(c, 404, "not_found");
        throw e;
      }
    }
    if (body.data.roundId) {
      return fail(
        c,
        400,
        "bad_request",
        "ふつうの列の項目には、ラウンドを紐づけられません。ラウンドの列に項目を作ってください",
      );
    }
    try {
      // 列・見せるか・色・列の名前を省いたら今のまま
      const item = await repo.updateScheduleItem(itemId, body.data, now().toISOString());
      const { columns, placed } = await settleLayout({ placed: item });
      return c.json({ item: toScheduleItemDto(placed!, columns.get(item.itemId) ?? 0) });
    } catch (e) {
      if (e instanceof NotFoundError) return fail(c, 404, "not_found");
      throw e;
    }
  });

  app.delete("/admin/schedule/:itemId", async (c) => {
    const itemId = c.req.param("itemId");
    try {
      await repo.deleteScheduleItem(itemId);
    } catch (e) {
      if (e instanceof NotFoundError) return fail(c, 404, "not_found");
      throw e;
    }
    // 何もなくなった列を詰める
    await settleLayout({ removedIds: [itemId] });
    return c.json({});
  });
}
