import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "./repository.js";
import { ROUND_ITEM_OVERLAP_MESSAGE } from "./routes/schedule.js";
import { createClient, useApiTest } from "./test-support.js";

describe("API", () => {
  const t = useApiTest();

  describe("スケジュール", () => {
    it("作成・更新・削除ができ、一覧は開始時刻の早い順", async () => {
      const admin = await t.adminClient();
      const toast = await admin("POST", "/api/admin/schedule", {
        title: " 乾杯 ",
        detail: "  幹事から一言\n  ",
        startMinute: 18 * 60 + 15,
        durationMinutes: 10,
      });
      expect(toast.status).toBe(201);
      expect(toast.body.item).toMatchObject({
        title: "乾杯",
        detail: "幹事から一言",
        startMinute: 1095,
        durationMinutes: 10,
      });
      await admin("POST", "/api/admin/schedule", {
        title: "開場",
        detail: "",
        startMinute: 18 * 60,
        durationMinutes: 15,
      });

      const list = await admin("GET", "/api/admin/schedule");
      expect(list.body.items.map((i: any) => i.title)).toEqual(["開場", "乾杯"]);
      expect(list.body.date).toBe("");

      // ドラッグで動かしたときと同じく、時刻と長さを変える
      const id = toast.body.item.itemId;
      const moved = await admin("PUT", `/api/admin/schedule/${id}`, {
        title: "乾杯",
        detail: "",
        startMinute: 17 * 60,
        durationMinutes: 20,
      });
      expect(moved.status).toBe(200);
      expect((await admin("GET", "/api/admin/schedule")).body.items.map((i: any) => i.title)).toEqual(["乾杯", "開場"]);

      expect((await admin("DELETE", `/api/admin/schedule/${id}`)).status).toBe(200);
      expect((await admin("DELETE", `/api/admin/schedule/${id}`)).status).toBe(404);
      expect(
        (
          await admin("PUT", `/api/admin/schedule/${id}`, {
            title: "x",
            detail: "",
            startMinute: 0,
            durationMinutes: 5,
          })
        ).status,
      ).toBe(404);
    });

    it('色は、作るときに省くと標準、直すときに省くと今のまま、"" で標準に戻す。決まっていない色は 400', async () => {
      const admin = await t.adminClient();
      const base = { title: "乾杯", detail: "", startMinute: 18 * 60, durationMinutes: 5 };
      const plain = await admin("POST", "/api/admin/schedule", base);
      expect(plain.body.item).not.toHaveProperty("color");
      const created = await admin("POST", "/api/admin/schedule", { ...base, title: "食事", color: "" });
      expect(created.status).toBe(201);
      expect(created.body.item).not.toHaveProperty("color");
      const id = created.body.item.itemId;
      const put = (body: object) => admin("PUT", `/api/admin/schedule/${id}`, { ...base, title: "食事", ...body });
      expect((await put({ color: "green" })).body.item.color).toBe("green");
      // ドラッグで動かしたときのように色を送らなければ、今の色のまま
      expect((await put({ startMinute: 19 * 60 })).body.item.color).toBe("green");
      const colorOf = async (title: string) =>
        (await admin("GET", "/api/admin/schedule")).body.items.find((i: any) => i.title === title).color;
      expect(await colorOf("食事")).toBe("green");
      expect((await put({ color: "" })).body.item).not.toHaveProperty("color");
      expect(await colorOf("食事")).toBeUndefined();
      expect((await put({ color: "pink" })).status).toBe(400);
      expect((await admin("POST", "/api/admin/schedule", { ...base, color: "#ff0000" })).status).toBe(400);
    });

    it("列は置いたまま。同じ列で重なったらすぐ右に列を足して移し、何もない列は詰める。列を超えて動かせる", async () => {
      const admin = await t.adminClient();
      const post = async (title: string, startMinute: number, column?: number) =>
        (await admin("POST", "/api/admin/schedule", { title, detail: "", startMinute, durationMinutes: 30, column }))
          .body.item;
      const columns = async () =>
        Object.fromEntries((await admin("GET", "/api/admin/schedule")).body.items.map((i: any) => [i.title, i.column]));
      const a = await post("A", 18 * 60);
      // 重ならなければ、左端の列のまま。別の列にも置ける
      await post("B", 18 * 60 + 30);
      const c = await post("C", 18 * 60, 1);
      expect(await columns()).toEqual({ A: 0, B: 0, C: 1 });
      // A と重なる D を左端の列に置くと、すぐ右に列を足して移す（もとの列 1 の C は列 2 へ）
      const d = await post("D", 18 * 60 + 15);
      expect(d.column).toBe(1);
      expect(await columns()).toEqual({ A: 0, B: 0, D: 1, C: 2 });
      // 列を超えて動かす（C を、空いている時間の列 0 の 19:00 へ）。何もなくなった列 2 は詰める
      const moved = await admin("PUT", `/api/admin/schedule/${c.itemId}`, {
        title: "C",
        detail: "",
        startMinute: 19 * 60,
        durationMinutes: 30,
        column: 0,
      });
      expect(moved.body.item.column).toBe(0);
      expect(await columns()).toEqual({ A: 0, B: 0, D: 1, C: 0 });
      // 列を省いて直すと、今の列のまま
      await admin("PUT", `/api/admin/schedule/${d.itemId}`, {
        title: "D2",
        detail: "",
        startMinute: 20 * 60,
        durationMinutes: 30,
      });
      expect(await columns()).toEqual({ A: 0, B: 0, C: 0, D2: 1 });
      // A を消しても、列 0 には B・C が残るので、D2 は列 1 のまま
      await admin("DELETE", `/api/admin/schedule/${a.itemId}`);
      expect(await columns()).toEqual({ B: 0, C: 0, D2: 1 });
    });

    it("何もない列を消すと、右の列が左へ詰まる", async () => {
      const admin = await t.adminClient();
      const post = async (title: string, column: number) =>
        (
          await admin("POST", "/api/admin/schedule", {
            title,
            detail: "",
            startMinute: 18 * 60,
            durationMinutes: 30,
            column,
          })
        ).body.item;
      const a = await post("A", 0);
      await post("B", 1);
      await post("C", 2);
      await admin("DELETE", `/api/admin/schedule/${a.itemId}`);
      const items = (await admin("GET", "/api/admin/schedule")).body.items;
      expect(Object.fromEntries(items.map((i: any) => [i.title, i.column]))).toEqual({ B: 0, C: 1 });
    });

    it("列を持つ前に作った項目は、時刻から決めた以前の並べ方の列で返し、次に直したときに保存する", async () => {
      const admin = await t.adminClient();
      const ts = "2026-01-01T00:00:00.000Z";
      await t.repo.createScheduleItem({
        itemId: "OLD1",
        title: "古い 1",
        detail: "",
        startMinute: 1080,
        durationMinutes: 60,
        createdAt: ts,
        updatedAt: ts,
      });
      await t.repo.createScheduleItem({
        itemId: "OLD2",
        title: "古い 2",
        detail: "",
        startMinute: 1110,
        durationMinutes: 60,
        createdAt: ts,
        updatedAt: ts,
      });
      const items = (await admin("GET", "/api/admin/schedule")).body.items;
      expect(items.map((i: any) => i.column)).toEqual([0, 1]);
      await admin("POST", "/api/admin/schedule", { title: "新", detail: "", startMinute: 1260, durationMinutes: 30 });
      expect((await t.repo.listScheduleItems()).map((i) => [i.itemId, i.column])).toContainEqual(["OLD2", 1]);
    });

    it("列は 0〜49 の整数", async () => {
      const admin = await t.adminClient();
      for (const column of [-1, 50, 1.5]) {
        const res = await admin("POST", "/api/admin/schedule", {
          title: "A",
          detail: "",
          startMinute: 0,
          durationMinutes: 30,
          column,
        });
        expect(res.status).toBe(400);
      }
    });

    it("終わりが 24:00 を越える・5 分未満・長すぎる詳細は 400", async () => {
      const admin = await t.adminClient();
      const post = (body: Record<string, unknown>) =>
        admin("POST", "/api/admin/schedule", {
          title: "x",
          detail: "",
          startMinute: 600,
          durationMinutes: 30,
          ...body,
        });
      expect((await post({ startMinute: 23 * 60 + 45, durationMinutes: 30 })).status).toBe(400);
      expect((await post({ durationMinutes: 4 })).status).toBe(400);
      expect((await post({ startMinute: -5 })).status).toBe(400);
      expect((await post({ detail: "あ".repeat(501) })).status).toBe(400);
      expect((await post({ title: "" })).status).toBe(400);
    });

    it("列ごとに参加者に見せないようにでき、置いた列に合わせる。参加者には見せない列を除いて詰めて返す", async () => {
      const admin = await t.adminClient();
      const post = async (title: string, startMinute: number, column: number, hidden?: boolean) =>
        (
          await admin("POST", "/api/admin/schedule", {
            title,
            detail: "",
            startMinute,
            durationMinutes: 30,
            column,
            hidden,
          })
        ).body.item;
      const state = async () =>
        Object.fromEntries(
          (await admin("GET", "/api/admin/schedule")).body.items.map((i: any) => [i.title, [i.column, i.hidden]]),
        );
      await post("A", 18 * 60, 0);
      const b = await post("B", 18 * 60, 1);
      await post("C", 18 * 60, 2);
      expect(b.hidden).toBe(false);

      // 列 1 を見せない
      const res = await admin("PUT", "/api/admin/schedule/columns/1", { hidden: true });
      expect(res.status).toBe(200);
      expect(res.body.items.find((i: any) => i.title === "B").hidden).toBe(true);
      expect(await state()).toEqual({ A: [0, false], B: [1, true], C: [2, false] });

      // 見せない列に作ると見せない。重なって右に足した列へ移っても見せないまま
      await post("D", 19 * 60, 1);
      await post("E", 18 * 60 + 10, 1);
      expect(await state()).toEqual({
        A: [0, false],
        B: [1, true],
        E: [2, true],
        C: [3, false],
        D: [1, true],
      });
      // 見せない列の項目を、見せる列へ動かすと見せる
      await admin("PUT", `/api/admin/schedule/${b.itemId}`, {
        title: "B",
        detail: "",
        startMinute: 20 * 60,
        durationMinutes: 30,
        column: 0,
      });
      expect((await state()).B).toEqual([0, false]);
      // 何もない列に置くときは、送った値（省けば今のまま）
      const f = await post("F", 21 * 60, 4, true);
      expect(f).toMatchObject({ column: 4, hidden: true });

      // 参加者には、見せない列（E の列・D の列・F の列）を除き、列を詰めて返す
      await admin("PUT", "/api/admin/settings", { ...DEFAULT_SETTINGS, scheduleVisible: true });
      const user = createClient(t.app);
      await user("POST", "/api/auth/register", { token: await t.issueToken(), name: "参加者", pin: "1234" });
      const shown = (await user("GET", "/api/schedule")).body.items;
      expect(Object.fromEntries(shown.map((i: any) => [i.title, i.column]))).toEqual({ A: 0, B: 0, C: 1 });

      // 見せる列に戻す
      await admin("PUT", "/api/admin/schedule/columns/1", { hidden: false });
      expect((await state()).D).toEqual([1, false]);
    });

    it("列に名前を付けられ、置いた項目は列の名前に合わせ、列が詰まっても名前がついてくる。参加者には見せる列の名前だけ返す", async () => {
      const admin = await t.adminClient();
      const post = async (title: string, startMinute: number, column: number) =>
        (await admin("POST", "/api/admin/schedule", { title, detail: "", startMinute, durationMinutes: 30, column }))
          .body.item;
      const state = async () =>
        Object.fromEntries(
          (await admin("GET", "/api/admin/schedule")).body.items.map((i: any) => [i.title, [i.column, i.columnName]]),
        );
      const a = await post("A", 18 * 60, 0);
      await post("B", 18 * 60, 1);
      await post("C", 18 * 60, 2);

      // 列 1・列 2 に名前を付ける（そろえて保存する）。空にすると消える
      const res = await admin("PUT", "/api/admin/schedule/columns/1", { name: " ﾒｲﾝ 会場 " });
      expect(res.status).toBe(200);
      expect(res.body.items.find((i: any) => i.title === "B").columnName).toBe("メイン 会場");
      await admin("PUT", "/api/admin/schedule/columns/2", { name: "控室" });
      await admin("PUT", "/api/admin/schedule/columns/0", { name: "仮" });
      await admin("PUT", "/api/admin/schedule/columns/0", { name: "" });
      expect(await state()).toEqual({ A: [0, undefined], B: [1, "メイン 会場"], C: [2, "控室"] });
      // 名前だけ変えても、見せるかは変わらない
      expect((await admin("GET", "/api/admin/schedule")).body.items.every((i: any) => i.hidden === false)).toBe(true);

      // 名前のある列に作ると、その名前になる。重なって右に足した列へ移っても名前は置いた列のまま
      const d = await post("D", 19 * 60, 1);
      expect(d.columnName).toBe("メイン 会場");
      await post("E", 18 * 60 + 10, 1);
      expect(await state()).toEqual({
        A: [0, undefined],
        B: [1, "メイン 会場"],
        D: [1, "メイン 会場"],
        E: [2, "メイン 会場"],
        C: [3, "控室"],
      });

      // 列 0 が空になって詰まっても、名前は列についてくる
      await admin("DELETE", `/api/admin/schedule/${a.itemId}`);
      expect(await state()).toEqual({
        B: [0, "メイン 会場"],
        D: [0, "メイン 会場"],
        E: [1, "メイン 会場"],
        C: [2, "控室"],
      });
      // 名前のある列へ動かすと、その列の名前になる（空いた列は詰まる）
      const e = (await admin("GET", "/api/admin/schedule")).body.items.find((i: any) => i.title === "E");
      await admin("PUT", `/api/admin/schedule/${e.itemId}`, {
        title: "E",
        detail: "",
        startMinute: 21 * 60,
        durationMinutes: 30,
        column: 2,
      });
      expect((await state()).E).toEqual([1, "控室"]);

      // 参加者には、見せない列の名前は返らない
      await admin("PUT", "/api/admin/schedule/columns/1", { hidden: true });
      await admin("PUT", "/api/admin/settings", { ...DEFAULT_SETTINGS, scheduleVisible: true });
      const user = createClient(t.app);
      await user("POST", "/api/auth/register", { token: await t.issueToken(), name: "参加者", pin: "1234" });
      const shown = (await user("GET", "/api/schedule")).body.items;
      expect(Object.fromEntries(shown.map((i: any) => [i.title, [i.column, i.columnName]]))).toEqual({
        B: [0, "メイン 会場"],
        D: [0, "メイン 会場"],
      });

      // 何も変えない・長すぎる名前は 400
      expect((await admin("PUT", "/api/admin/schedule/columns/0", {})).status).toBe(400);
      expect((await admin("PUT", "/api/admin/schedule/columns/0", { name: "あ".repeat(21) })).status).toBe(400);
    });

    it("列を持つ前に作った項目があっても、列を切り替えたときにほかの列の並びは変わらない", async () => {
      const admin = await t.adminClient();
      const ts = "2026-01-01T00:00:00.000Z";
      for (const itemId of ["OLD1", "OLD2"]) {
        await t.repo.createScheduleItem({
          itemId,
          title: itemId,
          detail: "",
          startMinute: 1080,
          durationMinutes: 60,
          createdAt: ts,
          updatedAt: ts,
        });
      }
      const state = async () =>
        Object.fromEntries(
          (await admin("GET", "/api/admin/schedule")).body.items.map((i: any) => [i.title, [i.column, i.hidden]]),
        );
      expect(await state()).toEqual({ OLD1: [0, false], OLD2: [1, false] });
      await admin("PUT", "/api/admin/schedule/columns/0", { hidden: true });
      expect(await state()).toEqual({ OLD1: [0, true], OLD2: [1, false] });
    });

    it("列の切り替えは、項目のある列だけ。値は真偽", async () => {
      const admin = await t.adminClient();
      await admin("POST", "/api/admin/schedule", { title: "A", detail: "", startMinute: 0, durationMinutes: 30 });
      expect((await admin("PUT", "/api/admin/schedule/columns/1", { hidden: true })).status).toBe(404);
      expect((await admin("PUT", "/api/admin/schedule/columns/x", { hidden: true })).status).toBe(404);
      expect((await admin("PUT", "/api/admin/schedule/columns/0", { hidden: "yes" })).status).toBe(400);
      const user = createClient(t.app);
      await user("POST", "/api/auth/register", { token: await t.issueToken(), name: "参加者", pin: "1234" });
      expect((await user("PUT", "/api/admin/schedule/columns/0", { hidden: true })).status).toBe(401);
    });

    it("列の項目をまとめて削除でき、右の列が詰まる。消すのは送った項目だけで、ほかの項目は残る。どれも無ければ 404", async () => {
      const admin = await t.adminClient();
      const post = (title: string, startMinute: number, column: number) =>
        admin("POST", "/api/admin/schedule", { title, detail: "", startMinute, durationMinutes: 30, column });
      // 列 0：A、列 1：B・C（取り込んだ列のつもり）、列 2：D
      await post("A", 0, 0);
      const b = (await post("B", 0, 1)).body.item.itemId;
      const cId = (await post("C", 60, 1)).body.item.itemId;
      await post("D", 0, 2);
      const res = await admin("DELETE", "/api/admin/schedule/columns/1", { itemIds: [b, cId] });
      expect(res.status).toBe(200);
      const columnsOf = (items: any[]) => Object.fromEntries(items.map((i) => [i.title, i.column]));
      expect(columnsOf(res.body.items)).toEqual({ A: 0, D: 1 });
      expect(res.body.date).toBe("");
      expect(columnsOf((await admin("GET", "/api/admin/schedule")).body.items)).toEqual({ A: 0, D: 1 });

      // 送った項目がどれも無い（消した後）・列が範囲外は 404。送る項目が無い・形が違えば 400
      expect((await admin("DELETE", "/api/admin/schedule/columns/1", { itemIds: [b, cId] })).status).toBe(404);
      expect((await admin("DELETE", "/api/admin/schedule/columns/x", { itemIds: [b] })).status).toBe(404);
      expect((await admin("DELETE", "/api/admin/schedule/columns/50", { itemIds: [b] })).status).toBe(404);
      expect((await admin("DELETE", "/api/admin/schedule/columns/0", { itemIds: [] })).status).toBe(400);
      expect((await admin("DELETE", "/api/admin/schedule/columns/0")).status).toBe(400);

      // 同じ列にあっても、送らなかった項目は消さない（画面で確かめた後に、ほかの画面から足された項目など）
      const e = (await post("E", 0, 1)).body.item.itemId;
      await post("F", 60, 1);
      const partial = await admin("DELETE", "/api/admin/schedule/columns/1", { itemIds: [e] });
      expect(columnsOf(partial.body.items)).toEqual({ A: 0, D: 1, F: 1 });
      const user = createClient(t.app);
      await user("POST", "/api/auth/register", { token: await t.issueToken(), name: "参加者", pin: "1234" });
      expect((await user("DELETE", "/api/admin/schedule/columns/0", { itemIds: [e] })).status).toBe(401);
      expect(columnsOf((await admin("GET", "/api/admin/schedule")).body.items)).toEqual({ A: 0, D: 1, F: 1 });
    });

    it("ラウンドを付けて作ると、ラウンドの列の項目になる。付け替えられ、無いラウンドは 400。ラウンドを消しても残る。参加者には返さない（#381・#388）", async () => {
      const admin = await t.adminClient();
      const round = (await admin("POST", "/api/admin/rounds", { name: "第 1 部", gameIds: [] })).body.round;
      const round2 = (await admin("POST", "/api/admin/rounds", { name: "第 2 部", gameIds: [] })).body.round;
      const base = { title: "第 1 部", detail: "", startMinute: 1140, durationMinutes: 30 };
      // 列・見せるか・列の名前を送っても使わない（列は 0、参加者に見せない）
      const created = await admin("POST", "/api/admin/schedule", {
        ...base,
        roundId: round.roundId,
        column: 3,
        hidden: false,
        columnName: "進行",
      });
      expect(created.status).toBe(201);
      expect(created.body.item).toMatchObject({ roundId: round.roundId, column: 0, hidden: true });
      expect(created.body.item).not.toHaveProperty("columnName");
      const id = created.body.item.itemId;
      // ふつうの列の項目は、ラウンドの列の項目とは別の一覧に入り、列の番号はラウンドの列を数えない
      await admin("POST", "/api/admin/schedule", { title: "開場", detail: "", startMinute: 1140, durationMinutes: 30 });
      const listed = (await admin("GET", "/api/admin/schedule")).body;
      expect(listed.items.map((i: { title: string; column: number }) => [i.title, i.column])).toEqual([["開場", 0]]);
      expect(listed.roundItems.map((i: { itemId: string }) => i.itemId)).toEqual([id]);
      // 省くと今のまま。別のラウンドに付け替えられる
      expect(
        (await admin("PUT", `/api/admin/schedule/${id}`, { ...base, title: "第 1 部（前半）" })).body.item.roundId,
      ).toBe(round.roundId);
      expect(
        (await admin("PUT", `/api/admin/schedule/${id}`, { ...base, roundId: round2.roundId })).body.item.roundId,
      ).toBe(round2.roundId);
      // 無いラウンド・形の違う ID・"" は 400（今の紐づけは変わらない）
      expect((await admin("PUT", `/api/admin/schedule/${id}`, { ...base, roundId: "NOSUCHROUND" })).status).toBe(400);
      expect((await admin("PUT", `/api/admin/schedule/${id}`, { ...base, roundId: "a-b" })).status).toBe(400);
      expect((await admin("PUT", `/api/admin/schedule/${id}`, { ...base, roundId: "" })).status).toBe(400);
      expect((await admin("POST", "/api/admin/schedule", { ...base, roundId: "NOSUCHROUND" })).status).toBe(400);
      expect((await t.repo.listScheduleItems()).find((i) => i.itemId === id)?.roundId).toBe(round2.roundId);

      // 参加者の一覧には入らない
      const a = await t.register("紐づけ 見る");
      await admin("PUT", "/api/admin/settings", { ...DEFAULT_SETTINGS, scheduleVisible: true });
      const shown = (await a.request("GET", "/api/schedule")).body.items;
      expect(shown.map((i: { title: string }) => i.title)).toEqual(["開場"]);

      // ラウンドを消しても紐づけは残る（画面が見つからないと出す）。消せば無くなる
      expect((await admin("DELETE", `/api/admin/rounds/${round2.roundId}`)).status).toBe(200);
      expect((await admin("GET", "/api/admin/schedule")).body.roundItems[0].roundId).toBe(round2.roundId);
      expect((await admin("DELETE", `/api/admin/schedule/${id}`)).status).toBe(200);
      expect((await admin("GET", "/api/admin/schedule")).body.roundItems).toEqual([]);
    });

    it("ラウンドの列の項目どうしは時間を重ねられない。ふつうの列の項目にはラウンドを付けられない（#388）", async () => {
      const admin = await t.adminClient();
      const round = (await admin("POST", "/api/admin/rounds", { name: "第 1 部", gameIds: [] })).body.round;
      const at = (startMinute: number, durationMinutes = 30) => ({
        title: "R",
        detail: "",
        startMinute,
        durationMinutes,
      });
      const first = (await admin("POST", "/api/admin/schedule", { ...at(1140), roundId: round.roundId })).body.item;
      // 重なると 409（ふつうの列の項目とは重なってよい）
      await admin("POST", "/api/admin/schedule", at(1140));
      const overlap = await admin("POST", "/api/admin/schedule", { ...at(1155), roundId: round.roundId });
      expect(overlap.status).toBe(409);
      expect(overlap.body.message).toBe(ROUND_ITEM_OVERLAP_MESSAGE);
      // 続けて置くのはよい。動かして重ねると 409、自分とは重ならない
      const second = (await admin("POST", "/api/admin/schedule", { ...at(1170), roundId: round.roundId })).body.item;
      expect((await admin("PUT", `/api/admin/schedule/${second.itemId}`, at(1160))).status).toBe(409);
      expect((await admin("PUT", `/api/admin/schedule/${first.itemId}`, at(1145, 25))).status).toBe(200);

      // 作った直後で一覧にまだ出ないときも、ラウンドの列の項目として扱う（一覧ではなく 1 件を読んで決める）
      const list = t.repo.listScheduleItems.bind(t.repo);
      t.repo.listScheduleItems = async () => (await list()).filter((i) => i.itemId !== second.itemId);
      const fresh = await admin("PUT", `/api/admin/schedule/${second.itemId}`, {
        ...at(1180),
        column: 2,
        hidden: false,
      });
      expect(fresh.status).toBe(200);
      expect(fresh.body.item).toMatchObject({ roundId: round.roundId, column: 0, hidden: true });
      t.repo.listScheduleItems = list;
      expect((await t.repo.getScheduleItem(second.itemId))?.hidden).toBe(true);
      expect((await admin("PUT", "/api/admin/schedule/NOSUCHITEM", at(1300))).status).toBe(404);

      // ふつうの列の項目に付けると 400（付かない）
      const plain = (await admin("POST", "/api/admin/schedule", at(1200))).body.item;
      const linked = await admin("PUT", `/api/admin/schedule/${plain.itemId}`, { ...at(1200), roundId: round.roundId });
      expect(linked.status).toBe(400);
      expect((await t.repo.listScheduleItems()).find((i) => i.itemId === plain.itemId)).not.toHaveProperty("roundId");

      // 列の操作（見せるか・名前・削除）は、ラウンドの列の項目に触れない
      const res = await admin("PUT", "/api/admin/schedule/columns/0", { hidden: true, name: "進行" });
      expect(res.status).toBe(200);
      expect(res.body.roundItems.map((i: { itemId: string }) => i.itemId).sort()).toEqual(
        [first.itemId, second.itemId].sort(),
      );
      const rounds = (await t.repo.listScheduleItems()).filter((i) => i.roundId);
      expect(rounds.map((i) => i.columnName)).toEqual([undefined, undefined]);
    });

    it("ロック中も、紐づけたラウンドは操作できる（ロックで止めるのはスケジュールの変更だけ。#381）", async () => {
      const admin = await t.adminClient();
      const q = (
        await admin("POST", "/api/admin/games", {
          format: "quiz",
          name: "ロック中 Q",
          choices: [
            { text: "A", points: 10 },
            { text: "B", points: 0 },
          ],
        })
      ).body.game;
      const round = (await admin("POST", "/api/admin/rounds", { name: "ロック中", gameIds: [q.gameId] })).body.round;
      await admin("POST", "/api/admin/schedule", {
        title: "ロック中の枠",
        detail: "",
        startMinute: 1200,
        durationMinutes: 30,
        roundId: round.roundId,
      });
      await admin("PUT", "/api/admin/schedule/lock", { locked: true });
      expect((await admin("POST", `/api/admin/rounds/${round.roundId}/open`)).status).toBe(200);
      expect((await admin("POST", `/api/admin/rounds/${round.roundId}/confirm`)).status).toBe(200);
      expect((await admin("POST", `/api/admin/rounds/${round.roundId}/unconfirm`)).status).toBe(200);
      await admin("PUT", "/api/admin/schedule/lock", { locked: false });
    });

    it("参加者には見せる設定のときだけ、日付と一緒に返す", async () => {
      const admin = await t.adminClient();
      await admin("POST", "/api/admin/schedule", { title: "開場", detail: "", startMinute: 1080, durationMinutes: 15 });
      const token = await t.issueToken();
      const user = createClient(t.app);
      await user("POST", "/api/auth/register", { token, name: "参加者", pin: "1234" });

      expect((await user("GET", "/api/schedule")).status).toBe(404);
      expect((await user("GET", "/api/admin/schedule")).status).toBe(401);

      expect(
        (await admin("PUT", "/api/admin/settings", { ...DEFAULT_SETTINGS, scheduleDate: "2026/12/20" })).status,
      ).toBe(400);
      await admin("PUT", "/api/admin/settings", {
        ...DEFAULT_SETTINGS,
        scheduleVisible: true,
        scheduleDate: "2026-12-20",
      });
      expect((await user("GET", "/api/me")).body.rules.scheduleVisible).toBe(true);
      const res = await user("GET", "/api/schedule");
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ date: "2026-12-20", items: [{ title: "開場", startMinute: 1080 }] });
    });

    it("ロック中は、項目の追加・更新・削除、列の名前・見せるかの切り替え・列の削除、イベントの日付の変更を 409 で断り、外すとまた変えられる（#379）", async () => {
      const admin = await t.adminClient();
      const created = await admin("POST", "/api/admin/schedule", {
        title: "開場",
        detail: "",
        startMinute: 18 * 60,
        durationMinutes: 15,
      });
      const id = created.body.item.itemId;
      expect((await admin("GET", "/api/admin/schedule")).body.locked).toBe(false);

      const locked = await admin("PUT", "/api/admin/schedule/lock", { locked: true });
      expect(locked.status).toBe(200);
      expect(locked.body).toEqual({ locked: true });
      expect((await admin("GET", "/api/admin/schedule")).body.locked).toBe(true);

      const item = { title: "乾杯", detail: "", startMinute: 18 * 60 + 15, durationMinutes: 10 };
      const attempts = [
        await admin("POST", "/api/admin/schedule", item),
        await admin("PUT", `/api/admin/schedule/${id}`, { ...item, title: "開場" }),
        await admin("DELETE", `/api/admin/schedule/${id}`),
        await admin("PUT", "/api/admin/schedule/columns/0", { name: "ステージ" }),
        await admin("PUT", "/api/admin/schedule/columns/0", { hidden: true }),
        await admin("DELETE", "/api/admin/schedule/columns/0", { itemIds: [id] }),
      ];
      for (const res of attempts) {
        expect(res.status).toBe(409);
        expect(res.body.message).toContain("ロック中");
      }
      // 何も変わっていない
      const after = (await admin("GET", "/api/admin/schedule")).body.items;
      expect(after).toEqual([expect.objectContaining({ itemId: id, title: "開場", startMinute: 1080, hidden: false })]);
      expect(after[0]).not.toHaveProperty("columnName");

      // イベントの日付は変えられないが、ほかの設定（日付が同じまま）は保存できる
      const { settings } = (await admin("GET", "/api/admin/settings")).body;
      const dated = await admin("PUT", "/api/admin/settings", { ...settings, scheduleDate: "2026-12-20" });
      expect(dated.status).toBe(409);
      expect(dated.body.message).toContain("ロック中");
      expect((await admin("PUT", "/api/admin/settings", { ...settings, rankingVisible: true })).status).toBe(200);
      expect((await admin("GET", "/api/admin/settings")).body.settings).toMatchObject({
        scheduleDate: "",
        rankingVisible: true,
      });

      // 参加者のスケジュールには、ロックの状態を付けない
      await admin("PUT", "/api/admin/settings", { ...settings, rankingVisible: true, scheduleVisible: true });
      const a = await t.register("田中");
      const shown = await a.request("GET", "/api/schedule");
      expect(shown.status).toBe(200);
      expect(shown.body).not.toHaveProperty("locked");

      // 外すとまた変えられる
      expect((await admin("PUT", "/api/admin/schedule/lock", { locked: false })).body).toEqual({ locked: false });
      expect((await admin("POST", "/api/admin/schedule", item)).status).toBe(201);
      expect((await admin("PUT", "/api/admin/settings", { ...settings, scheduleDate: "2026-12-20" })).status).toBe(200);
      // ロックの切り替えも管理者だけ
      expect((await a.request("PUT", "/api/admin/schedule/lock", { locked: true })).status).toBe(401);
      expect((await admin("PUT", "/api/admin/schedule/lock", { locked: "yes" })).status).toBe(400);
    });
  });
});
