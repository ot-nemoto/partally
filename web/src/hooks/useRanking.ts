import type { RankingResponse } from "@partally/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../api";
import { useOnReload } from "./useReload";

/** 開始時刻を覚えるキー。Ranking と Trend で同じ値を使い、このタブを閉じるまで覚える（#400） */
const FROM_KEY = "partally.admin.rankingFrom";

/**
 * 管理画面の Ranking・Trend の開始時刻（ISO の文字列）。無ければ全期間。
 * sessionStorage に覚えるので、Ranking と Trend を行き来しても同じ時刻で出る
 */
export function useRankingFrom(): [string | undefined, (from: string | undefined) => void] {
  const [from, setFromState] = useState<string | undefined>(() => {
    try {
      return sessionStorage.getItem(FROM_KEY) ?? undefined;
    } catch {
      return undefined;
    }
  });
  const setFrom = useCallback((value: string | undefined) => {
    setFromState(value);
    try {
      if (value) sessionStorage.setItem(FROM_KEY, value);
      else sessionStorage.removeItem(FROM_KEY);
    } catch {
      // 覚えられなくても、この画面では使える
    }
  }, []);
  return [from, setFrom];
}

/**
 * 管理画面の Ranking・Trend で使うランキング。画面を開いたとき・「更新」・開始時刻を変えたときに取り直す。
 * from があれば、その時刻から後に入ったポイントだけで出す（#400）
 */
export function useRanking(from?: string) {
  const [data, setData] = useState<RankingResponse>();
  const [error, setError] = useState<string>();

  // 「更新」を続けて押して読み込みが重なったとき、後から返ってきた古い応答で戻さない
  const latestRequest = useRef(0);
  const load = useCallback(() => {
    const request = ++latestRequest.current;
    api<RankingResponse>("GET", from ? `/admin/ranking?from=${encodeURIComponent(from)}` : "/admin/ranking")
      .then((res) => {
        if (request !== latestRequest.current) return;
        setData(res);
        setError(undefined);
      })
      .catch((e) => request === latestRequest.current && setError(errorMessage(e)));
  }, [from]);

  useEffect(load, [load]);
  useOnReload(load);

  return { data, error };
}
