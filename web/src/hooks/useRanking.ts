import type { RankingResponse, Settings, SettingsResponse } from "@partally/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../api";
import { useOnReload } from "./useReload";

/** 端末の今日の日付（YYYY-MM-DD） */
function todayDate(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 開始時刻（HH:MM）を、イベントの日付（無ければ今日）のその時刻（端末の時刻）の ISO にする */
export function rankingFromOf(time: string, scheduleDate: string): string | undefined {
  if (!time) return undefined;
  const at = Date.parse(`${scheduleDate || todayDate()}T${time}`);
  return Number.isNaN(at) ? undefined : new Date(at).toISOString();
}

/**
 * 管理画面の Ranking・Trend の開始時刻（#400・#403）。設定（rankingFromTime）に時刻だけを保存するので、
 * どの幹事の画面でも同じ開始時刻になり、データの書き出し・取り込みで引き継げる。
 * from は「イベントの日付（無ければ今日）＋時刻」の日時。画面を開いたときと「更新」で読み直す
 */
export function useRankingFrom() {
  const [settings, setSettings] = useState<Settings>();
  const [error, setError] = useState<string>();
  const load = useCallback(() => {
    api<SettingsResponse>("GET", "/admin/settings")
      .then((res) => {
        setSettings(res.settings);
        setError(undefined);
      })
      .catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);
  useOnReload(load);

  /** 開始時刻を保存する（空なら全期間）。今の設定を読み直し、開始時刻だけを変える */
  const setTime = useCallback(async (time: string) => {
    try {
      const { settings: current } = await api<SettingsResponse>("GET", "/admin/settings");
      const res = await api<SettingsResponse>("PUT", "/admin/settings", { ...current, rankingFromTime: time });
      setSettings(res.settings);
      setError(undefined);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  const time = settings?.rankingFromTime ?? "";
  return {
    /** 設定を読み終えたか（読む前に全期間のランキングを取りに行かないため） */
    loaded: settings !== undefined || error !== undefined,
    time,
    from: settings ? rankingFromOf(time, settings.scheduleDate) : undefined,
    setTime,
    error,
  };
}

/**
 * 管理画面の Ranking・Trend で使うランキング。画面を開いたとき・「更新」・開始時刻を変えたときに取り直す。
 * from があれば、その時刻から後に入ったポイントだけで出す（#400）
 */
export function useRanking(from?: string, enabled = true) {
  const [data, setData] = useState<RankingResponse>();
  const [error, setError] = useState<string>();

  // 「更新」を続けて押して読み込みが重なったとき、後から返ってきた古い応答で戻さない
  const latestRequest = useRef(0);
  const load = useCallback(() => {
    if (!enabled) return;
    const request = ++latestRequest.current;
    api<RankingResponse>("GET", from ? `/admin/ranking?from=${encodeURIComponent(from)}` : "/admin/ranking")
      .then((res) => {
        if (request !== latestRequest.current) return;
        setData(res);
        setError(undefined);
      })
      .catch((e) => request === latestRequest.current && setError(errorMessage(e)));
  }, [from, enabled]);

  useEffect(load, [load]);
  useOnReload(load);

  return { data, error };
}
