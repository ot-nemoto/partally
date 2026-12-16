import {
  ARCHIVE_MAX_BYTES,
  type GamesResponse,
  type PrizesResponse,
  type RoundsResponse,
  type ScheduleResponse,
} from "@partally/shared";
import type { DataArchive } from "@partally/shared/data-archive";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, errorMessage } from "../../api";
import { PageTitle } from "../../components/PageTitle";
import { useOnReload } from "../../hooks/useReload";
import { tr, useT } from "../../i18n";
import { type CurrentData, DataImportDialog } from "./data/DataImportDialog";
import { dateStamp, download } from "./data/files";
import { exportGames } from "./data/games";
import { exportPrizes } from "./data/prizes";
import { exportSchedule } from "./data/schedule";
import { exportQrImage, exportSettings } from "./data/settings";

/** ZIP のライブラリは使うときだけ読み込む（管理画面のほかのページを重くしない） */
const loadArchive = () => import("@partally/shared/data-archive");

type Kind = "prizes" | "games" | "schedule" | "settings";

/** 並びはヘッダーのメニュー（Game・Prize・Schedule・Setting）と同じ */
const KIND_LABEL: Record<Kind, [ja: string, en: string]> = {
  games: ["ゲーム", "Games"],
  prizes: ["景品", "Prizes"],
  schedule: ["スケジュール", "Schedule"],
  settings: ["設定", "Settings"],
};

/**
 * データの移行（Data）。ゲーム・景品・スケジュール・設定のうち選んだものを 1 つの ZIP に書き出し、
 * 次のイベントやリハーサル用の環境で取り込む
 */
export function AdminData() {
  const t = useT();
  const [current, setCurrent] = useState<CurrentData>();
  const [error, setError] = useState<string>();
  const [selected, setSelected] = useState<Record<Kind, boolean>>({
    prizes: true,
    games: true,
    schedule: true,
    settings: true,
  });
  const [exporting, setExporting] = useState(false);
  const [reading, setReading] = useState(false);
  const [imported, setImported] = useState<DataArchive>();
  /** 知らせ（日本語・英語。表示するときに言語を選ぶ） */
  const [message, setMessage] = useState<[ja: string, en: string]>();
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const [prizes, games, schedule, rounds] = await Promise.all([
        api<PrizesResponse>("GET", "/admin/prizes"),
        api<GamesResponse>("GET", "/admin/games"),
        api<ScheduleResponse>("GET", "/admin/schedule"),
        api<RoundsResponse>("GET", "/admin/rounds"),
      ]);
      setCurrent({
        prizes: prizes.prizes,
        gameCount: games.games.length,
        scheduleItems: schedule.items,
        scheduleRoundItems: schedule.roundItems ?? [],
        rounds: rounds.rounds,
        scheduleDate: schedule.date,
        scheduleLocked: schedule.locked === true,
      });
      setError(undefined);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useOnReload(load);

  const counts: Record<Kind, number | undefined> = {
    prizes: current?.prizes.length,
    games: current?.gameCount,
    // 消したラウンドにつながったままの項目は書き出さないので、数えない（#418）
    schedule:
      current &&
      current.scheduleItems.length +
        current.scheduleRoundItems.filter((i) => current.rounds.some((r) => r.roundId === i.roundId)).length,
    settings: undefined,
  };
  /** 書き出せるか（0 件の種類は書き出さない。設定はいつも書き出せる） */
  const available = (kind: Kind) => kind === "settings" || (counts[kind] ?? 0) > 0;
  const chosen = (Object.keys(KIND_LABEL) as Kind[]).filter((kind) => selected[kind] && available(kind));

  async function exportNow() {
    setExporting(true);
    setMessage(undefined);
    try {
      const { buildDataArchive } = await loadArchive();
      // 画像の署名付き URL には期限があるので、開いたままの一覧ではなく今の内容から取る
      const data: DataArchive = {
        prizes: chosen.includes("prizes") ? await exportPrizes() : undefined,
        games: chosen.includes("games") ? await exportGames() : undefined,
        schedule: chosen.includes("schedule") ? await exportSchedule() : undefined,
        settings: chosen.includes("settings") ? await exportSettings() : undefined,
        qrImage: chosen.includes("settings") ? await exportQrImage() : undefined,
      };
      const now = new Date();
      const zip = buildDataArchive(data, now.toISOString());
      download(new Blob([zip as BlobPart], { type: "application/zip" }), `partally-data-${dateStamp(now)}.zip`);
      const en = chosen.map((kind) => KIND_LABEL[kind][1].toLowerCase());
      setMessage([
        `${chosen.map((kind) => KIND_LABEL[kind][0]).join("・")}を書き出しました。`,
        `Exported ${en.length > 1 ? `${en.slice(0, -1).join(", ")} and ${en.at(-1)}` : en[0]}.`,
      ]);
    } catch (e) {
      // 画像を取れなかったときは、どの画像かを出す（通信の失敗・サーバのエラーは決まった文にする）
      const reason =
        e instanceof Error && !(e instanceof ApiError) && !(e instanceof TypeError) ? e.message : errorMessage(e);
      alert(tr(`エクスポートできませんでした。${reason}`, `Export failed. ${reason}`));
    } finally {
      setExporting(false);
    }
  }

  async function pick(file: File | undefined) {
    if (!file) return;
    setMessage(undefined);
    // 間違えて大きなファイルを選んでも画面が固まらないよう、読む前に大きさを確かめる
    if (file.size > ARCHIVE_MAX_BYTES) {
      alert(
        tr(
          `このファイルは取り込めません。\nファイルが大きすぎます（${ARCHIVE_MAX_BYTES / 1024 / 1024}MB まで）。`,
          `This file can’t be imported.\nIt’s too large (up to ${ARCHIVE_MAX_BYTES / 1024 / 1024} MB).`,
        ),
      );
      return;
    }
    setReading(true);
    try {
      const { readDataArchive } = await loadArchive();
      const result = readDataArchive(new Uint8Array(await file.arrayBuffer()));
      if (result.ok) {
        // 取り込まない理由や件数が、この画面を開いた後の変更とずれないよう、今のデータを読み直してから開く（#418）
        await load();
        setImported(result.data);
      } else
        alert(tr(`このファイルは取り込めません。\n${result.error}`, `This file can’t be imported.\n(${result.error})`));
    } catch (e) {
      alert(tr(`ファイルを読めませんでした。${errorMessage(e)}`, `The file couldn’t be read. ${errorMessage(e)}`));
    } finally {
      setReading(false);
    }
  }

  return (
    <section className="admin-data">
      <PageTitle en="Data" ja="データの移行" />
      <p className="muted small">
        {t(
          "ゲーム・景品・スケジュール・設定を 1 つの ZIP ファイルに書き出し、次のイベント（データを消した後）やリハーサル用の環境で取り込めます。",
          "Export games, prizes, the schedule and settings into one ZIP file, and import it for the next event (after the data is cleared) or into a rehearsal environment.",
        )}
      </p>
      {error && <p className="error">{error}</p>}

      <div className="card data-card">
        <h2>{t("エクスポート", "Export")}</h2>
        <p className="muted small">{t("書き出すものを選んでください。", "Choose what to export.")}</p>
        <div className="data-kinds">
          {(Object.keys(KIND_LABEL) as Kind[]).map((kind) => (
            <label key={kind} className="import-option">
              <input
                type="checkbox"
                checked={selected[kind] && available(kind)}
                disabled={!current || !available(kind) || exporting}
                onChange={(e) => setSelected({ ...selected, [kind]: e.target.checked })}
              />
              <span>
                {t(...KIND_LABEL[kind])}
                {counts[kind] !== undefined && (
                  <span className="muted">{t(`（${counts[kind]} 件）`, ` (${counts[kind]})`)}</span>
                )}
              </span>
            </label>
          ))}
        </div>
        <p className="muted small">
          {t(
            "ゲームは作り直すのに要るもの（形式・名前・説明・画像・選択肢・枠・点数の範囲・正解の数・合言葉など）を入れ、開催・終了の状態、答え、抽選の順番、結果入力の枠に選んだ人は入れません。",
            "Games include what’s needed to recreate them (format, name, description, images, choices, slots, points ranges, correct number, keyword, etc.), but not their status, answers, draw order or the people chosen for slots.",
          )}
        </p>
        <div className="buttons">
          <button
            type="button"
            className="primary"
            onClick={exportNow}
            disabled={exporting || !current || chosen.length === 0}
          >
            {exporting ? t("書き出し中…", "Exporting…") : t("エクスポート", "Export")}
          </button>
        </div>
      </div>

      <div className="card data-card">
        <h2>{t("インポート", "Import")}</h2>
        <p className="muted small">
          {t(
            "エクスポートした ZIP を選ぶと、中身を見て、取り込むものと取り込み方（追加か置き換えか）を選べます。以前に景品・ゲーム・スケジュールの画面で書き出したファイル（ZIP・JSON）も取り込めます。",
            "Choose an exported ZIP to see its contents and pick what to import and how (add or replace). Files exported earlier from the Prize, Game or Schedule screens (ZIP/JSON) can be imported too.",
          )}
        </p>
        <div className="buttons">
          <button type="button" onClick={() => fileRef.current?.click()} disabled={reading || !current}>
            {reading ? t("読み込み中…", "Loading…") : t("ファイルを選ぶ", "Choose file")}
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".zip,.json,application/zip,application/json"
          hidden
          onChange={(e) => {
            void pick(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
      {message && <p className="small">{t(...message)}</p>}

      {imported && current && (
        <DataImportDialog
          data={imported}
          current={current}
          onClose={() => setImported(undefined)}
          onDone={(skipped) => {
            setImported(undefined);
            setMessage(
              skipped > 0
                ? [
                    `取り込みました（ラウンドの項目 ${skipped} 件は取り込んでいません）。`,
                    `Imported (${skipped === 1 ? "1 round item was" : `${skipped} round items were`} skipped).`,
                  ]
                : ["取り込みました。", "Imported."],
            );
            void load();
          }}
          onStopped={() => {
            setImported(undefined);
            setMessage([
              "取り込みは途中で止まりました。取り込めたものだけ入っています。",
              "The import stopped partway. Items imported before it stopped have been kept.",
            ]);
            void load();
          }}
        />
      )}
    </section>
  );
}
