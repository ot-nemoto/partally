import {
  PRIZE_IMAGE_MAX_EDGE,
  type QrImageResponse,
  type Settings,
  type SettingsResponse,
  TIE_BREAK_LABEL,
  TIE_BREAK_LABEL_EN,
} from "@partally/shared";
import type { DataArchive, SettingsArchive } from "@partally/shared/data-archive";
import { useEffect, useState } from "react";
import { api } from "../../../api";
import { tr, useLang, useT } from "../../../i18n";
import { processImage } from "../../../photos/process";
import { uploadQrImage } from "../prizeImage";
import { fetchImage, imageFile } from "./files";

/** 今の設定を書き出す形にする（イベントの日付はスケジュールの側で扱う） */
export async function exportSettings(): Promise<SettingsArchive> {
  const { settings } = await api<SettingsResponse>("GET", "/admin/settings");
  const { scheduleDate: _date, ...rest } = settings;
  return rest;
}

/** QR コードのカードの画像を書き出す（設定と一緒に移す。登録していなければ null。#413） */
export async function exportQrImage(): Promise<Uint8Array | null> {
  const { imageUrl } = await api<QrImageResponse>("GET", "/admin/settings/qr-image");
  return imageUrl ? await fetchImage(imageUrl, tr("QR コードのカード", "QR code cards")) : null;
}

/** QR コードのカードの画像を取り込む。null なら今の画像を外す */
export async function importQrImage(image: Uint8Array | null): Promise<void> {
  const imageId = image ? await uploadQrImage(await processImage(imageFile(image), PRIZE_IMAGE_MAX_EDGE)) : null;
  await api<QrImageResponse>("PUT", "/admin/settings/qr-image", { imageId });
}

/**
 * 設定を保存する。settings を渡すと取り込んだ設定に置き換え、scheduleDate を渡すとイベントの日付を変える
 * （どちらも、今の設定に重ねて保存する。渡さなかったものは今のまま）
 */
export async function saveSettings(changes: { settings?: SettingsArchive; scheduleDate?: string }): Promise<void> {
  const { settings } = await api<SettingsResponse>("GET", "/admin/settings");
  const next: Settings = {
    ...settings,
    ...changes.settings,
    scheduleDate: changes.scheduleDate ?? settings.scheduleDate,
  };
  await api<SettingsResponse>("PUT", "/admin/settings", next);
}

/** 取り込む設定の中身（Setting 画面の見出しの順） */
export function SettingsPreview(props: { settings: SettingsArchive; qrImage: DataArchive["qrImage"] }) {
  const s = props.settings;
  const { qrImage } = props;
  // 画像のプレビュー用 URL。作った effect の片付けで解放する
  const [qrImageUrl, setQrImageUrl] = useState<string>();
  useEffect(() => {
    if (!qrImage) return;
    const url = URL.createObjectURL(imageFile(qrImage));
    setQrImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [qrImage]);
  const t = useT();
  const lang = useLang();
  const show = (v: boolean | undefined) => (v ? t("見せる", "shown") : t("見せない", "hidden"));
  const tieBreak = lang === "en" ? TIE_BREAK_LABEL_EN : TIE_BREAK_LABEL;
  const rows: [string, string][] = [
    [
      t("写真の公開方法", "How photos go public"),
      s.moderation === "pre"
        ? t("管理者が承認してから公開", "After an admin approves")
        : t("アップロードと同時に公開", "As soon as uploaded"),
    ],
    [
      t("ポイント", "Points"),
      t(
        `写真 1 枚 ${s.uploadPoints}・選ばれた ${s.favoritePoints}・選んだ ${s.favoriteGivenPoints ?? "-"}`,
        `Photo ${s.uploadPoints} · favorite received ${s.favoritePoints} · favorite given ${s.favoriteGivenPoints ?? "-"}`,
      ),
    ],
    [
      t("ホーム画面", "Home screen"),
      t(
        `ポイントを${s.showPoints === false ? "見せない" : "見せる"}・ゲームの点数を${s.showGamePoints === false ? "見せない" : "見せる"}`,
        `Points ${show(s.showPoints !== false)} · game points ${show(s.showGamePoints !== false)}`,
      ),
    ],
    [
      t("お気に入り", "Favorites"),
      t(
        `${s.favoritesEnabled ? "受け付ける" : "受け付けない"}・1 人 ${s.favoriteLimit} 枚まで`,
        `${s.favoritesEnabled ? "Open" : "Closed"} · up to ${s.favoriteLimit} per person`,
      ),
    ],
    [
      t("同じポイントのときの順位", "Ranking for equal points"),
      s.tieBreakOrder?.map((k) => tieBreak[k]).join(" → ") ?? "-",
    ],
    [
      t("ランキングの開始時刻", "Ranking start time"),
      // 時刻だけを引き継ぐ（日付は取り込んだ先のイベントの日付。#403）。古いファイルには無いので、今のまま
      s.rankingFromTime === undefined
        ? t("ファイルに無い（今のまま）", "Not in the file (unchanged)")
        : s.rankingFromTime
          ? t(`${s.rankingFromTime}（日付はイベントの日付）`, `${s.rankingFromTime} (on the event date)`)
          : t("全期間", "All time"),
    ],
    [
      t("参加者への公開", "What participants can see"),
      t(
        `ランキング ${show(s.rankingVisible)}・推移 ${show(s.trendVisible)}・景品 ${show(s.prizesVisible)}・スケジュール ${show(s.scheduleVisible)}・ゲームの結果 ${show(s.gameResultsVisible)}・ホームの順位 ${show(s.homeRankVisible)}・ホームの景品 ${show(s.homePrizeVisible)}・発表の演出 ${show(s.homeRaceVisible)}`,
        `Ranking ${show(s.rankingVisible)} · trend ${show(s.trendVisible)} · prizes ${show(s.prizesVisible)} · schedule ${show(s.scheduleVisible)} · game results ${show(s.gameResultsVisible)} · home rank ${show(s.homeRankVisible)} · home prize ${show(s.homePrizeVisible)} · announcement replay ${show(s.homeRaceVisible)}`,
      ),
    ],
    [
      // 取り込むと、参加者がログインできなくなることがあるので、目立つように出す（#490）
      t("参加者のログイン", "Participant login"),
      // 古いファイルには無いので、今のまま
      s.participantLoginClosed === undefined
        ? t("ファイルに無い（今のまま）", "Not in the file (unchanged)")
        : s.participantLoginClosed
          ? t(
              "止める（取り込むと、参加者はログインできなくなります）",
              "Closed (participants can’t log in after importing)",
            )
          : t("受け付ける", "Open"),
    ],
  ];
  return (
    <table className="import-table">
      <tbody>
        {rows.map(([label, value]) => (
          <tr key={label}>
            <th scope="row" className="nowrap">
              {label}
            </th>
            <td>{value}</td>
          </tr>
        ))}
        <tr>
          <th scope="row" className="nowrap">
            {t("QR コードのカードの画像", "QR card image")}
          </th>
          <td>
            {/* 以前のファイルには項目が無いので、今の画像のまま（#413） */}
            {qrImage === undefined ? (
              t("ファイルに無い（今のまま）", "Not in the file (unchanged)")
            ) : qrImage === null ? (
              t("なし（今の画像があれば外す）", "None (removes the current image, if any)")
            ) : (
              <img
                className="prize-image small import-qr-image"
                src={qrImageUrl}
                alt={t("取り込む画像", "Image to import")}
              />
            )}
          </td>
        </tr>
      </tbody>
    </table>
  );
}
