import { afterEach, describe, expect, it, vi } from "vitest";
import { postPresigned } from "./presignedPost";

const target = { url: "https://example.test/upload", fields: { key: "uploads/p1/thumb.jpg" } };
const jpeg = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" });

afterEach(() => {
  vi.unstubAllGlobals();
});

/** fetch を差し替え、送られたフォームを記録する */
function stubFetch(...results: (Response | Error)[]) {
  const forms: FormData[] = [];
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    forms.push(init.body as FormData);
    const r = results.shift()!;
    if (r instanceof Error) throw r;
    return r;
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, forms };
}

describe("postPresigned（#405）", () => {
  it("1 回目で送れたら、送り直さない", async () => {
    const { fetchMock } = stubFetch(new Response(null, { status: 204 }));
    const res = await postPresigned(target, jpeg, "photo.jpg");
    expect(res.status).toBe(204);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("1 回目が断られたら、同じ送り先・同じ項目でその場で送り直す", async () => {
    const { fetchMock, forms } = stubFetch(new Response(null, { status: 400 }), new Response(null, { status: 204 }));
    const res = await postPresigned(target, jpeg, "photo.jpg");
    expect(res.status).toBe(204);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([target.url, target.url]);
    for (const form of forms) {
      expect(form.get("key")).toBe("uploads/p1/thumb.jpg");
      expect((form.get("file") as File).size).toBe(3);
    }
  });

  it("1 回目が通信エラーでも、送り直す", async () => {
    const { fetchMock } = stubFetch(new TypeError("Load failed"), new Response(null, { status: 204 }));
    expect((await postPresigned(target, jpeg, "photo.jpg")).ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("2 回目も失敗したら、2 回目の結果を返す（3 回目は送らない）", async () => {
    const { fetchMock } = stubFetch(new Response(null, { status: 400 }), new Response(null, { status: 403 }));
    expect((await postPresigned(target, jpeg, "photo.jpg")).status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    stubFetch(new Response(null, { status: 400 }), new TypeError("Load failed"));
    await expect(postPresigned(target, jpeg, "photo.jpg")).rejects.toThrow("Load failed");
  });
});
