import { type AdminDto, type AdminsResponse, addAdminRequestSchema } from "@partally/shared";
import type { Context, Hono } from "hono";
import { type Env, fail, parseBody } from "../http.js";
import type { AdminRecord } from "../repository.js";
import type { AppContext } from "./context.js";

const toAdminDto = (admin: AdminRecord): AdminDto => ({
  adminId: admin.adminId,
  email: admin.email,
  role: admin.role,
  status: admin.status,
  createdAt: admin.createdAt,
  activatedAt: admin.activatedAt,
});

/** 管理者の登録・一覧・削除（#502）。プライマリー管理者だけが使える（共有のパスワードで入った人も使えない） */
export function registerAdminsRoutes(app: Hono<Env>, ctx: AppContext) {
  const { repo, mailLogin, now, newId } = ctx;

  const requirePrimary = async (c: Context<Env>, next: () => Promise<void>) => {
    if (c.get("admin")?.role !== "primary") return fail(c, 403, "forbidden");
    await next();
  };
  app.use("/admin/admins", requirePrimary);
  app.use("/admin/admins/*", requirePrimary);

  const list = async () => ({ admins: (await repo.listAdmins()).map(toAdminDto) }) satisfies AdminsResponse;
  // アドレスが URL（アクセスの記録）に残らないよう、ID で指定する
  const find = async (adminId: string) => (await repo.listAdmins()).find((a) => a.adminId === adminId);

  app.get("/admin/admins", async (c) => c.json(await list()));

  app.post("/admin/admins", async (c) => {
    if (!mailLogin) return fail(c, 404, "not_found");
    const body = await parseBody(c, addAdminRequestSchema);
    if (!body.ok) return body.response;
    const { email } = body.data;
    if (await repo.getAdmin(email)) return fail(c, 409, "admin_exists");
    // 途中で失敗したら一覧に載せない（もう一度登録すれば、続きから同じ結果になる）
    await mailLogin.addUser(email);
    await mailLogin.requestMailVerification(email);
    const admin: AdminRecord = {
      adminId: newId(),
      email,
      role: "admin",
      status: "pending",
      createdAt: now().toISOString(),
    };
    if (!(await repo.addAdmin(admin))) return fail(c, 409, "admin_exists");
    return c.json(await list(), 201);
  });

  // 確認メールをもう一度送る（リンクは 24 時間で切れるため）
  app.post("/admin/admins/:adminId/resend", async (c) => {
    if (!mailLogin) return fail(c, 404, "not_found");
    const admin = await find(c.req.param("adminId"));
    if (!admin) return fail(c, 404, "not_found");
    await mailLogin.requestMailVerification(admin.email);
    return c.json({});
  });

  app.delete("/admin/admins/:adminId", async (c) => {
    const admin = await find(c.req.param("adminId"));
    if (!admin) return fail(c, 404, "not_found");
    if (!(await repo.deleteAdmin(admin.email, admin.adminId))) return fail(c, 409, "invalid_state");
    // 一覧から消えた時点で、ログインもセッションも使えない。Cognito に残っても害は無いので、失敗しても成功にする
    await mailLogin
      ?.removeUser(admin.email)
      .catch((e) => console.error(JSON.stringify({ removeAdminUser: e instanceof Error ? e.name : "unknown" })));
    return c.json(await list());
  });
}
