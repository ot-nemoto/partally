import { beforeEach } from "vitest";
import { FakeMailLogin } from "./admin-mail-login.js";
import { type AppDeps, createApp } from "./app.js";
import { MemoryRepository } from "./memory-repository.js";
import { MemoryPhotoStorage } from "./memory-storage.js";
import type { Repository } from "./repository.js";
import { hashSecretId, newSecretId } from "./session.js";
import type { UrlSigner } from "./url-signer.js";

/** テスト用の管理者（プライマリーではない） */
export const TEST_ADMIN = { adminId: "TEST_ADMIN", email: "test-admin@example.com" };

/** 管理者としてログインした簡易クライアント（ログインの API を通さず、保存先にセッションを作る） */
export async function createAdminClient(app: App, repo: Repository) {
  await repo.addAdmin({ ...TEST_ADMIN, role: "admin", status: "active", createdAt: "2026-01-01T00:00:00.000Z" });
  const id = newSecretId();
  await repo.putAdminSession(hashSecretId(id), {
    ...TEST_ADMIN,
    expiresAt: Number.MAX_SAFE_INTEGER,
  });
  return createClient(app, { admin_session: id });
}

/** 取り込みで JPEG と見なされる最小限のデータ（先頭が FF D8 FF）。rest は後ろに足す中身 */
export const jpegBytes = (...rest: number[]) => new Uint8Array([0xff, 0xd8, 0xff, ...rest]);

/** 署名の代わりに印を付けるだけの署名器 */
export const testSigner: UrlSigner = {
  approvedCookies: () => ({ "CloudFront-Policy": "policy", "CloudFront-Signature": "sig" }),
  signPath: (path) => `${path}?signed`,
};

export type App = ReturnType<typeof createApp>;
export type Client = ReturnType<typeof createClient>;

/** Set-Cookie を保持して次のリクエストに付ける簡易クライアント */
export function createClient(app: App, cookies: Record<string, string> = {}) {
  const jar = new Map<string, string>(Object.entries(cookies));

  return async function request(method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = {};
    if (body !== undefined || method !== "GET") headers["content-type"] = "application/json";
    // パスに関係なくすべての Cookie を送る（Path 属性の扱いは実ブラウザに任せる）
    if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");

    const res = await app.request(path, {
      method,
      headers,
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    });
    for (const cookie of res.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const [name, value] = pair!.split("=");
      if (/max-age=0/i.test(cookie) || value === "") jar.delete(name!);
      else jar.set(name!, value!);
    }
    // biome-ignore lint/suspicious/noExplicitAny: テストでは応答の形を気にせず読む
    return { status: res.status, body: (await res.json()) as any, headers: res.headers };
  };
}

/**
 * API のテストの準備。テストごとに、メモリの保存先と新しいアプリを作る（beforeEach を登録する）。
 * options で、アプリに渡す依存を変えられる。返す t のプロパティはテストごとに作り直されるので、テストの中で t.repo のように読む
 */
export function useApiTest(options: Partial<AppDeps> = {}) {
  const t = {
    repo: undefined as unknown as MemoryRepository,
    storage: undefined as unknown as MemoryPhotoStorage,
    app: undefined as unknown as App,
    /** アプリの randomInt が順に返す値（二つ名の抽選・抽選ゲームの当選順）。無くなったら 0 */
    randomInts: [] as number[],
    /** 結果整合の読み取りを待つ間に差し込む動き（抽選の確定など）。既定は何もしない */
    settle: async () => {},
    /** 未使用の QR のトークンを 1 つ作る */
    issueToken: async () => {
      const [token] = await t.repo.createTokens([`tok${++tokenSeq}`.padEnd(22, "x")], "2026-01-01T00:00:00.000Z");
      return token!.token;
    },
    /** QR で名前を登録した参加者。randomInts を渡すと、それを二つ名の抽選に使う */
    register: async (name: string, randomInts?: number[]) => {
      const token = await t.issueToken();
      if (randomInts) t.randomInts = randomInts;
      const request = createClient(t.app);
      const reg = await request("POST", "/api/auth/register", { token, name, pin: "1234" });
      return { request, userId: reg.body.user.userId as string };
    },
    /**
     * 参加者のゲームの結果（終了したラウンドの中のゲームを、ラウンドの順に並べたもの）。結果は終了したラウンドの分しか
     * 返らないので、ゲームの出し方を確かめるテストは、先に roundOf で終了したゲームを終了したラウンドに入れておく（#382）
     */
    gameResults: async (request: Client) =>
      // biome-ignore lint/suspicious/noExplicitAny: テストでは応答の形を気にせず読む
      ((await request("GET", "/api/game-results")).body.rounds as { games: any[] }[]).flatMap((r) => r.games),
    /**
     * 終了したゲームを、終了したラウンドに入れる（1 問ずつ開始・終了したゲームの結果を見るため。リポジトリに直接作る）。
     * 本物の API で作れる状態だけにするため、終了していないゲームを渡すと失敗にし、1 つのラウンドの中のゲームはどれも
     * 同じ時刻に終了したものだけにする（まとめて出すラウンドと同じ）。gameIds を省くと、終了したゲームのうちラウンドに
     * 入っていないものを、ゲームごとに 1 つずつのラウンドに入れる
     */
    roundOf: async (ids?: string[]) => {
      if (!ids) {
        const inRound = new Set((await t.repo.listRounds()).flatMap((r) => r.gameIds));
        const games = (await t.repo.listGames())
          .filter((g) => g.status === "confirmed" && !inRound.has(g.gameId))
          .sort((a, b) => (a.confirmedAt ?? "").localeCompare(b.confirmedAt ?? ""));
        for (const g of games) await t.roundOf([g.gameId]);
        return;
      }
      const games = await Promise.all(ids.map((id) => t.repo.getGame(id)));
      const times = new Set(games.map((g) => (g?.status === "confirmed" ? g.confirmedAt : undefined)));
      if (times.has(undefined)) throw new Error(`roundOf: 終了していないゲームがある（${ids.join(", ")}）`);
      if (times.size > 1)
        throw new Error(`roundOf: 終了した時刻が違うゲームは 1 つのラウンドに入れない（${ids.join(", ")}）`);
      const at = [...times][0] as string;
      await t.repo.createRound({
        roundId: `R${++roundSeq}`,
        name: `ラウンド ${roundSeq}`,
        gameIds: ids,
        status: "confirmed",
        position: roundSeq,
        createdAt: at,
        updatedAt: at,
        openedAt: at,
        confirmedAt: at,
      });
    },
    /** 管理者としてログインした簡易クライアント */
    adminClient: () => createAdminClient(t.app, t.repo),
  };
  let tokenSeq = 0;
  let roundSeq = 0;

  beforeEach(() => {
    t.repo = new MemoryRepository();
    t.storage = new MemoryPhotoStorage();
    t.randomInts = [];
    t.settle = async () => {};
    let id = 0;
    t.app = createApp({
      repo: t.repo,
      storage: t.storage,
      signer: testSigner,
      sessionSecret: "test-secret",
      mailLogin: new FakeMailLogin("123456"),
      secureCookies: true,
      ...options,
      // 乱数をテストから指定できるようにする（未指定なら 0）
      randomInt: () => t.randomInts.shift() ?? 0,
      // 結果整合の読み取りを待たない（メモリ実装はすぐ反映される）。待つ間の動きはテストから差し込む
      settle: () => t.settle(),
      // 本番の ULID と同じく、文字列順が発行順になるようにする
      newId: () => `ID${String(++id).padStart(4, "0")}`,
    });
  });

  return t;
}
