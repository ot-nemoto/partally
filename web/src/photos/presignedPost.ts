import type { PresignedPost } from "@partally/shared";

/**
 * 署名付き POST で画像を送る。断られたり通信エラーになったりしたら、同じ送り先にその場で 1 回だけ送り直す。
 * WebKit では、まれにファイルの中身だけが 0 バイトで届き、S3（ローカルでは受け口）に断られることがある（#405）。
 * 同じキーへの上書きなので、送り直しても二重にはならない。2 回目の結果（失敗なら例外か ok でない応答）を返す。
 * file は送るたびに Blob を作り直せるよう関数で受け取る（iOS Safari で使い回した Blob が送れないことがあるため）
 */
export async function postPresigned(target: PresignedPost, file: () => Blob, filename: string): Promise<Response> {
  try {
    const res = await send(target, file(), filename);
    if (res.ok) return res;
  } catch {
    // 2 回目で失敗したときに、その理由を呼び出し元へ伝える
  }
  return send(target, file(), filename);
}

function send(target: PresignedPost, file: Blob, filename: string): Promise<Response> {
  const form = new FormData();
  for (const [k, v] of Object.entries(target.fields)) form.append(k, v);
  form.append("file", file, filename);
  return fetch(target.url, { method: "POST", body: form });
}
