import {
  type PrizeDto,
  type RoundsResponse,
  SCHEDULE_COLUMNS_MAX,
  type ScheduleItemDto,
  type ScheduleResponse,
} from "@partally/shared";
import type { DataArchive } from "@partally/shared/data-archive";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, errorMessage } from "../../../api";
import { confirmDialog } from "../../../components/ConfirmDialog";
import { Modal } from "../../../components/Modal";
import { useT } from "../../../i18n";
import { type CurrentGames, GamePreview, gameRemovers, importGame, importRounds, loadCurrentGames } from "./games";
import { importPrize, PrizePreview } from "./prizes";
import { importRoundItem, importScheduleItem, SchedulePreview } from "./schedule";
import { planScheduleImport, type ScheduleImportPlan } from "./scheduleColumns";
import { fileRounds, planRoundItems, type RoundTarget } from "./scheduleRounds";
import { importQrImage, SettingsPreview, saveSettings } from "./settings";

type Mode = "add" | "replace";

/** スケジュールを取り込めない（列が上限を超える・ロック中）。理由の文をそのまま出す（スケジュールの欄にも出る） */
class ScheduleBlockedError extends Error {}

/** 今あるもの（置き換えで消すもの・件数の表示に使う） */
export interface CurrentData {
  prizes: PrizeDto[];
  gameCount: number;
  scheduleItems: ScheduleItemDto[];
  /** ラウンドの列の項目（#418） */
  scheduleRoundItems: ScheduleItemDto[];
  /** 今のラウンド（並びの順） */
  rounds: { roundId: string; name: string }[];
  scheduleDate: string;
  /** スケジュールがロック中か（ロック中はスケジュールを取り込めない。#379） */
  scheduleLocked: boolean;
}

/**
 * 取り込みの画面。ファイルに入っている種類ごとに中身を見せ、取り込むものと取り込み方を選んでから、
 * ゲーム → 景品 → スケジュール → 設定の順に 1 件ずつ取り込む。
 * 置き換えは、その種類をすべて取り込めてから今のものを消す（途中で失敗しても、今のものが無くならないように）。
 * スケジュールのラウンドの項目だけは、時間が重なるものをサーバが作らせないので、最後に、今のものを消してから作る（#418）
 */
export function DataImportDialog(props: {
  data: DataArchive;
  current: CurrentData;
  onClose: () => void;
  /** 取り込めた。skipped は、始める前に理由を出して取り込まなかったラウンドの項目の数 */
  onDone: (skipped: number) => void;
  /** 途中で止まった後に閉じた（そこまでに取り込んだものは入っている） */
  onStopped: () => void;
}) {
  const t = useT();
  const { data, current } = props;
  const [include, setInclude] = useState({
    prizes: !!data.prizes,
    games: !!data.games,
    schedule: !!data.schedule,
    // 設定は写真の公開方法や参加者への公開まで変わるので、選んだときだけ取り込む
    settings: false,
  });
  const [gameMode, setGameMode] = useState<Mode>("add");
  const [prizeMode, setPrizeMode] = useState<Mode>("add");
  const [scheduleMode, setScheduleMode] = useState<Mode>("add");
  const [withDate, setWithDate] = useState(false);
  const [progress, setProgress] = useState<string>();
  const [error, setError] = useState<string>();
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  const locked = running || finished;

  // 取り込みは画面から 1 件ずつ送るので、途中でタブを閉じたり読み込み直したりすると、途中まで作った状態で止まり、
  // どこまで終わったかも出ない。件数が多いと長くかかるので、取り込んでいる間は離れる前にブラウザに確かめさせる
  useEffect(() => {
    if (!running) return;
    const confirmLeave = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // preventDefault() だけでは確かめない、古いブラウザ向け
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", confirmLeave);
    return () => window.removeEventListener("beforeunload", confirmLeave);
  }, [running]);
  const nothing = !Object.values(include).some(Boolean);
  // 選び直したら、前に押したときの理由（列が多すぎるなど）は消す
  // biome-ignore lint/correctness/useExhaustiveDependencies: 選んだものが変わったときだけ消す
  useEffect(() => {
    if (!started.current) setError(undefined);
  }, [include, gameMode, prizeMode, scheduleMode]);
  /** 取り込みを始めたか（ボタンを続けて押しても 2 回取り込まないよう、状態の反映を待たずに止める） */
  const started = useRef(false);
  /** 「取り込む」を押したときに読み直した今のスケジュールの項目（開いた後にほかの画面で変わっていることがある） */
  const [scheduleItems, setScheduleItems] = useState<ScheduleItemDto[]>(current.scheduleItems);
  /** 同じく、今のスケジュールのラウンドの項目と、今のラウンド（#418） */
  const [scheduleRoundItems, setScheduleRoundItems] = useState(current.scheduleRoundItems);
  const [currentRounds, setCurrentRounds] = useState<RoundTarget[]>(current.rounds);
  /** 「取り込む」を押したときに読み直した、スケジュールのロックの状態 */
  const [scheduleLocked, setScheduleLocked] = useState(current.scheduleLocked);
  // 今の列と取り込む列を合わせて上限を超えると、途中で作れなくなって止まるので、始める前に分かるようにする
  // （置き換えも、取り込めてから今の項目を消すので同じ）
  // 全件の並べ直しをたどるので、取り込み中の進み具合の描画のたびには数え直さない
  const schedulePlan = useMemo(
    () => data.schedule && planScheduleImport(scheduleItems, data.schedule.items),
    [scheduleItems, data.schedule],
  );
  const withGames = include.games && data.games !== undefined;
  /**
   * ラウンドの項目をどのラウンドにつなぐか・取り込まないものはどれか（#418）。ゲームも取り込むなら作り直すラウンド、
   * 取り込まないなら今のラウンドにつなぐ。置き換えでは今のラウンドの項目を先に消すので、重なりは見ない
   */
  const roundItemPlan = useMemo(
    () =>
      planRoundItems(
        data.schedule?.roundItems ?? [],
        withGames ? fileRounds(data.games ?? []) : currentRounds,
        scheduleMode === "replace" ? [] : scheduleRoundItems,
      ),
    [data, withGames, currentRounds, scheduleMode, scheduleRoundItems],
  );
  /** 置き換えで消す、今の項目の数（ラウンドの項目は、ファイルに一覧があるときだけ置き換える） */
  const currentItemCount = scheduleItems.length + (data.schedule?.roundItems ? scheduleRoundItems.length : 0);
  const fileRoundItemCount = data.schedule?.roundItems?.length ?? 0;
  const tooManyColumns = include.schedule && schedulePlan !== undefined && !schedulePlan.fits;
  const lockedSchedule = include.schedule && data.schedule !== undefined && scheduleLocked;
  /** スケジュールがロック中のときの理由 */
  const scheduleLockedMessage = t(
    "スケジュールがロック中のため取り込めません。スケジュールの画面でロックを外すか、スケジュールを選ばずに取り込んでください。",
    "The schedule is locked, so it can’t be imported. Turn off the lock on the Schedule page, or import without the schedule.",
  );
  /** 列が上限を超えるときの理由 */
  const tooManyColumnsMessage = (plan: ScheduleImportPlan) =>
    t(
      `今の項目は ${plan.current} 列あり、取り込むと ${plan.total} 列になって上限の ${SCHEDULE_COLUMNS_MAX} 列を超えるため取り込めません（置き換えも、取り込んでから今の項目を消すので同じです）。スケジュールの画面で今の項目を減らすか、スケジュールを選ばずに取り込んでください。`,
      `The current items use ${plan.current} columns, and importing would make ${plan.total}, over the limit of ${SCHEDULE_COLUMNS_MAX} columns, so they can’t be imported (replacing also adds the imported items before deleting the current ones). Reduce the current items on the Schedule page, or import without the schedule.`,
    );

  /**
   * 今のスケジュールを読み直して、取り込みの計画を立て直す（開いた後や、ゲーム・景品を取り込んでいる間に、ほかの画面で
   * 列が増えているかもしれないので）。上限を超えるなら ScheduleBlockedError を投げる（理由は、スケジュールの欄にも出る）
   */
  async function replanSchedule(): Promise<{
    plan: ScheduleImportPlan;
    items: ScheduleItemDto[];
    roundItems: ScheduleItemDto[];
    rounds: RoundTarget[];
  }> {
    const [{ items, roundItems = [], locked }, { rounds: allRounds }] = await Promise.all([
      api<ScheduleResponse>("GET", "/admin/schedule"),
      api<RoundsResponse>("GET", "/admin/rounds"),
    ]);
    const rounds = allRounds.map(({ roundId, name }) => ({ roundId, name }));
    setScheduleItems(items);
    setScheduleRoundItems(roundItems);
    setCurrentRounds(rounds);
    setScheduleLocked(locked === true);
    if (locked) throw new ScheduleBlockedError(scheduleLockedMessage);
    const plan = planScheduleImport(items, data.schedule!.items);
    if (!plan.fits) throw new ScheduleBlockedError(tooManyColumnsMessage(plan));
    return { plan, items, roundItems, rounds };
  }

  /** 今のスケジュール（項目とロック）を読み直す */
  async function recheckSchedule() {
    try {
      const { items, roundItems = [], locked } = await api<ScheduleResponse>("GET", "/admin/schedule");
      setScheduleItems(items);
      setScheduleRoundItems(roundItems);
      setScheduleLocked(locked === true);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function run() {
    if (started.current) return;
    started.current = true;
    setError(undefined);
    try {
      await runImport();
    } finally {
      started.current = false;
      setRunning(false);
      setProgress(undefined);
    }
  }

  async function runImport() {
    // 押した時点の今のスケジュールで確かめ直す（置き換えで消す項目と、確認の件数もこの時点のもの）
    let schedule: Awaited<ReturnType<typeof replanSchedule>> | undefined;
    if (include.schedule && data.schedule) {
      try {
        schedule = await replanSchedule();
      } catch (e) {
        // 列が多すぎるときの理由は、読み直した項目でスケジュールの欄に出るので、下には重ねて出さない
        if (!(e instanceof ScheduleBlockedError)) setError(errorMessage(e));
        return;
      }
    }
    // ゲームの置き換えは、押した時点の今のゲーム・ラウンドを消す。開催中のものは消せないので、何も取り込まずに止める
    let games: CurrentGames | undefined;
    if (include.games && data.games && gameMode === "replace") {
      try {
        games = await loadCurrentGames();
      } catch (e) {
        setError(errorMessage(e));
        return;
      }
      if ([...games.games, ...games.rounds].some((g) => g.status === "open")) {
        setError(
          t(
            "開催中のゲーム（またはラウンド）があるので、ゲームを置き換えられません。Game の画面で終了するか下書きに戻してから、取り込んでください。",
            "A game (or round) is in progress, so games can’t be replaced. End it or return it to draft on the Game screen, then import.",
          ),
        );
        return;
      }
    }
    const confirmed = games?.games.filter((g) => g.status === "confirmed").length ?? 0;
    const currentSchedule = schedule?.items ?? current.scheduleItems;
    /** 置き換えで消す、今のラウンドの項目（ファイルに一覧があるときだけ。以前のファイルでは触らない） */
    const removedRoundItems =
      schedule && scheduleMode === "replace" && data.schedule?.roundItems ? schedule.roundItems : [];
    /** 取り込まないラウンドの項目の数（押した時点の今のスケジュール・ラウンドで決め直す） */
    const skipping = schedule
      ? planRoundItems(
          data.schedule?.roundItems ?? [],
          withGames ? fileRounds(data.games ?? []) : schedule.rounds,
          scheduleMode === "replace" ? [] : schedule.roundItems,
        ).filter((p) => p.problem).length
      : 0;
    const removing = [
      games &&
        games.games.length + games.rounds.length > 0 &&
        t(
          `ゲーム ${games.games.length} 件${confirmed > 0 ? `（うち終了したもの ${confirmed} 件。そのゲームで入ったポイントも消えます）` : ""}${games.rounds.length > 0 ? `・ラウンド ${games.rounds.length} 件` : ""}`,
          `${games.games.length === 1 ? "1 game" : `${games.games.length} games`}${confirmed > 0 ? ` (${confirmed} ended; the points from them will be removed too)` : ""}${games.rounds.length > 0 ? ` and ${games.rounds.length === 1 ? "1 round" : `${games.rounds.length} rounds`}` : ""}`,
        ),
      include.prizes &&
        prizeMode === "replace" &&
        current.prizes.length > 0 &&
        t(
          `景品 ${current.prizes.length} 件`,
          current.prizes.length === 1 ? "1 prize" : `${current.prizes.length} prizes`,
        ),
      include.schedule &&
        scheduleMode === "replace" &&
        currentSchedule.length > 0 &&
        t(
          `スケジュールの項目 ${currentSchedule.length} 件`,
          currentSchedule.length === 1 ? "1 schedule item" : `${currentSchedule.length} schedule items`,
        ),
      removedRoundItems.length > 0 &&
        t(
          `スケジュールのラウンドの項目 ${removedRoundItems.length} 件`,
          removedRoundItems.length === 1
            ? "1 round item on the schedule"
            : `${removedRoundItems.length} round items on the schedule`,
        ),
    ].filter(Boolean);
    const notes = [
      removing.length > 0 &&
        t(
          `今の${removing.join("・")}を削除し、取り込んだものに置き換えます。`,
          `The current ${removing.join(" and ")} will be deleted and replaced with the imported ones.`,
        ),
      skipping > 0 &&
        t(
          `ラウンドの項目 ${skipping} 件は取り込みません（理由は一覧に出ています）。`,
          `${skipping === 1 ? "1 round item" : `${skipping} round items`} won’t be imported (see the list for why).`,
        ),
      include.settings &&
        t("設定は、取り込んだ内容に置き換わります。", "Settings will be replaced with the imported ones."),
    ].filter(Boolean);
    if (
      notes.length > 0 &&
      !(await confirmDialog(t(`${notes.join("\n")}\nよろしいですか？`, `${notes.join("\n")}\nContinue?`)))
    )
      return;

    setRunning(true);
    /** 今していること（止まったときの表示に使う） */
    let doing = "";
    /** 置き換えで、今のものを消している途中か（止まったときに、残っている分があると知らせる） */
    let removingNow = false;
    /** 置き換えで、今のラウンドの項目を 1 件でも消したか（作り終える前に止まると、今のものも無くなっているので知らせる） */
    let roundItemsRemoved = false;
    let skipped = 0;
    /** 作り直したラウンド */
    let createdRounds: RoundTarget[] = [];
    const done: string[] = [];
    /** 置き換えで、今のものを 1 件ずつ消す（ほかの画面で先に消されていたもの（404）は飛ばす） */
    async function removeCurrent([label, labelEn]: [ja: string, en: string], removers: (() => Promise<unknown>)[]) {
      removingNow = removers.length > 0;
      for (const [i, remove] of removers.entries()) {
        doing = t(`今の${label}の削除`, `deleting the current ${labelEn.toLowerCase()}`);
        setProgress(
          t(
            `今の${label}を削除中… ${i + 1} / ${removers.length}`,
            `Deleting the current ${labelEn.toLowerCase()}… ${i + 1} / ${removers.length}`,
          ),
        );
        try {
          await remove();
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) throw e;
        }
      }
      removingNow = false;
    }
    /** items を 1 件ずつ取り込む。置き換えのときは、取り込めてから今のものを消す（ほかの画面で消されていたら飛ばす） */
    async function step<T>(
      [label, labelEn, singular]: [ja: string, en: string, enSingular: string],
      items: T[],
      nameOf: (item: T) => string,
      importOne: (item: T) => Promise<void>,
      removers: (() => Promise<unknown>)[] = [],
    ) {
      for (const [i, item] of items.entries()) {
        doing = t(`${label}の ${i + 1} 件目（${nameOf(item)}）`, `${labelEn} item ${i + 1} (${nameOf(item)})`);
        setProgress(
          t(
            `${label}を取り込み中… ${i + 1} / ${items.length}`,
            `Importing ${labelEn.toLowerCase()}… ${i + 1} / ${items.length}`,
          ),
        );
        await importOne(item);
      }
      await removeCurrent([label, labelEn], removers);
      done.push(
        t(`${label} ${items.length} 件`, `${items.length} ${(items.length === 1 ? singular : labelEn).toLowerCase()}`),
      );
    }
    try {
      if (include.games && data.games) {
        // 作ったゲームの ID を覚え、ファイルのラウンドを作り直す
        const ids: string[] = [];
        await step(
          ["ゲーム", "Games", "Game"],
          data.games,
          (g) => g.name,
          async (g) => {
            ids.push(await importGame(g));
          },
        );
        if (data.games.some((g) => g.round)) {
          doing = t("ラウンドの作成", "creating rounds");
          setProgress(t("ラウンドを作成中…", "Creating rounds…"));
          createdRounds = await importRounds(data.games, ids);
          const created = createdRounds.length;
          done.push(t(`ラウンド ${created} 件`, `${created} ${created === 1 ? "round" : "rounds"}`));
        }
        // 置き換えなら、ラウンドまで作り直してから、押した時点の今のラウンド・ゲームを消す
        if (games) {
          const { rounds, games: gameList } = gameRemovers(games);
          await removeCurrent(["ラウンド", "Rounds"], rounds);
          await removeCurrent(["ゲーム", "Games"], gameList);
        }
      }
      if (include.prizes && data.prizes) {
        const removers =
          prizeMode === "replace" ? current.prizes.map((p) => () => api("DELETE", `/admin/prizes/${p.prizeId}`)) : [];
        await step(["景品", "Prizes", "Prize"], data.prizes, (p) => p.name, importPrize, removers);
      }
      if (include.schedule && data.schedule) {
        // ゲーム・景品を取り込んでいる間に、ほかの画面で列が増えているかもしれないので、送る直前に計画を立て直す
        // （超えるなら、スケジュールは 1 件も作らずに止める）
        doing = t("スケジュールの確かめ", "checking the schedule");
        const { plan, roundItems, rounds } = await replanSchedule();
        // 置き換えで消すのは、押した時点の今の項目（確認で件数を伝えたもの）
        const removers =
          scheduleMode === "replace"
            ? currentSchedule.map((item) => () => api("DELETE", `/admin/schedule/${item.itemId}`))
            : [];
        // 送る順と列は planScheduleImport() で決める（今の項目の右に、ファイルの列の並びのまま、左の列から）。
        // 置き換えなら、今の項目を消すと左の列が詰まり、ファイルのとおりの列になる
        await step(
          ["スケジュール", "Schedule items", "Schedule item"],
          plan.items,
          (item) => item.title,
          importScheduleItem,
          removers,
        );
        // ラウンドの項目は最後に行う。置き換えなら、時間が重なると作れないので、今のもの（確認で件数を伝えたもの）を先に消す
        if (data.schedule.roundItems) {
          const removedIds = new Set(removedRoundItems.map((i) => i.itemId));
          const planned = planRoundItems(
            data.schedule.roundItems,
            withGames ? createdRounds : rounds,
            roundItems.filter((i) => !removedIds.has(i.itemId)),
          );
          const linked = planned.filter((p) => !p.problem);
          skipped = planned.length - linked.length;
          await removeCurrent(
            ["ラウンドの項目", "Round items"],
            removedRoundItems.map((item) => async () => {
              await api("DELETE", `/admin/schedule/${item.itemId}`);
              roundItemsRemoved = true;
            }),
          );
          if (linked.length > 0) {
            await step(
              ["ラウンドの項目", "Round items", "Round item"],
              linked,
              (p) => p.item.round.name,
              (p) => importRoundItem(p, removedRoundItems.length > 0),
            );
          }
          roundItemsRemoved = false;
        }
      }
      const date = include.schedule && withDate ? data.schedule?.date : undefined;
      if ((include.settings && data.settings) || date) {
        doing = t("設定の保存", "saving settings");
        setProgress(t("設定を保存中…", "Saving settings…"));
        await saveSettings({ settings: include.settings ? data.settings : undefined, scheduleDate: date });
        // QR コードのカードの画像は設定と一緒に取り込む（以前のファイルには無いので、今の画像のまま。#413）
        if (include.settings && data.qrImage !== undefined) {
          done.push(t("設定", "settings"));
          doing = t("QR コードのカードの画像の保存", "saving the QR card image");
          await importQrImage(data.qrImage);
        }
      }
      props.onDone(skipped);
    } catch (e) {
      const before =
        done.length > 0 ? t(`（${done.join("・")}は取り込み済み）`, ` (already imported: ${done.join(", ")})`) : "";
      const left = roundItemsRemoved
        ? t(
            "今のラウンドの項目は消し始めていて、取り込むラウンドの項目はまだ入っていないものがあります。スケジュールの画面で確かめ、足りないものを置き直してください。",
            "Some current round items were already deleted, and some imported ones haven’t been added yet. Check the Schedule page and add the missing ones. ",
          )
        : removingNow
          ? t("今のもののうち、まだ消していない分は残っています。", "Current items not yet deleted are still there. ")
          : "";
      const reason = e instanceof ScheduleBlockedError ? e.message : errorMessage(e);
      setError(
        t(`${doing}で止まりました${before}。${left}${reason}`, `Stopped at ${doing}${before}. ${left}${reason}`),
      );
      setFinished(true);
    }
  }

  return (
    <Modal
      className="dialog import-dialog"
      label={t("インポート", "Import")}
      // 途中で止まった後は、どう閉じても止まったことを伝える（取り込めたものを見せるため、一覧も読み直す）
      onClose={finished ? props.onStopped : props.onClose}
      closable={!running}
    >
      <div className="card">
        <h2>{t("インポート", "Import")}</h2>
        <p className="small">
          {t(
            "取り込むものを選んでください。上から順に取り込みます。",
            "Choose what to import. Items are imported from the top.",
          )}
        </p>
        {data.games && (
          <Section
            title={t(`ゲーム（${data.games.length} 件）`, `Games (${data.games.length})`)}
            checked={include.games}
            onCheck={(v) => setInclude({ ...include, games: v })}
            disabled={locked}
            preview={<GamePreview items={data.games} />}
          >
            <p className="muted small">
              {t(
                "作った順に、下書きとして作ります。結果入力の枠に選ぶ人は、取り込んだ後に選んでください。",
                "Created as drafts, in the order they were made. Choose people for result-entry slots after importing.",
              )}
            </p>
            <ModeChoice
              name="game-mode"
              noun={t("ゲーム", "games")}
              count={current.gameCount}
              mode={gameMode}
              onChange={setGameMode}
              addNote={t(
                "今のゲームとラウンドは残し、取り込んだゲームとラウンドをその後ろに足します。",
                "The current games and rounds stay; the imported ones are added after them.",
              )}
              replaceNote={t(
                "今のゲーム（終了したものも）とラウンドをすべて消します。終了したゲームで入ったポイントも消えます。開催中のゲームがあるときは取り込めません。",
                "Deletes all current games (including ended ones) and rounds. Points from ended games are removed too. Not possible while a game is in progress.",
              )}
            />
          </Section>
        )}
        {data.prizes && (
          <Section
            title={t(`景品（${data.prizes.length} 件）`, `Prizes (${data.prizes.length})`)}
            checked={include.prizes}
            onCheck={(v) => setInclude({ ...include, prizes: v })}
            disabled={locked}
            preview={<PrizePreview items={data.prizes} />}
          >
            <ModeChoice
              name="prize-mode"
              noun={t("景品", "prizes")}
              count={current.prizes.length}
              mode={prizeMode}
              onChange={setPrizeMode}
              addNote={t(
                "同じ順位に、今の景品と取り込んだ景品の両方が割り当たることがあります。",
                "A position may end up with both a current and an imported prize.",
              )}
            />
          </Section>
        )}
        {data.schedule && (
          <Section
            title={t(
              `スケジュール（${data.schedule.items.length} 件${fileRoundItemCount > 0 ? `・ラウンドの項目 ${fileRoundItemCount} 件` : ""}）`,
              `Schedule (${data.schedule.items.length}${fileRoundItemCount > 0 ? `, ${fileRoundItemCount} round ${fileRoundItemCount === 1 ? "item" : "items"}` : ""})`,
            )}
            checked={include.schedule}
            onCheck={(v) => setInclude({ ...include, schedule: v })}
            disabled={locked}
            preview={<SchedulePreview items={data.schedule.items} roundItems={roundItemPlan} withGames={withGames} />}
          >
            <ModeChoice
              name="schedule-mode"
              noun={t("項目", "items")}
              count={currentItemCount}
              mode={scheduleMode}
              onChange={setScheduleMode}
              addNote={t(
                "取り込んだ項目は、今の項目の右の列に、ファイルの列の並びのまま置きます。",
                "Imported items go in columns to the right of the current ones, keeping the file’s column order.",
              )}
            />
            {fileRoundItemCount > 0 && (
              <p className="muted small">
                {withGames
                  ? t(
                      "ラウンドの項目は、一緒に取り込むゲームのラウンドにつなぎます。",
                      "Round items are linked to the rounds imported with the games.",
                    )
                  : t(
                      "ラウンドの項目は、今ある同じ名前のラウンドにつなぎます。",
                      "Round items are linked to the current rounds with the same names.",
                    )}
              </p>
            )}
            {/* 今のラウンドの項目は、つながる先が消えても残り、同じ時間のものを取り込めなくする */}
            {withGames &&
              gameMode === "replace" &&
              scheduleMode === "add" &&
              fileRoundItemCount > 0 &&
              scheduleRoundItems.length > 0 && (
                <p className="error small">
                  {t(
                    "ゲームを置き換えると今のラウンドが消えますが、今のラウンドの項目は残り、同じ時間の項目は取り込まれません。ラウンドの項目も入れ替えるときは、ここでも「置き換える」を選んでください。",
                    "Replacing games deletes the current rounds, but the current round items stay, and imported ones at the same time are skipped. To swap the round items too, choose to replace here as well.",
                  )}
                </p>
              )}
            {/* 取り込みの途中で止まったときは、下に止まった理由として出るので、重ねて出さない */}
            {lockedSchedule && !error && (
              <p className="error small">
                {scheduleLockedMessage} {/* ほかの画面でロックを外したときに、閉じずに確かめ直せるようにする */}
                <button type="button" className="link" onClick={() => void recheckSchedule()} disabled={running}>
                  {t("ロックを確かめ直す", "Check the lock again")}
                </button>
              </p>
            )}
            {!lockedSchedule && tooManyColumns && schedulePlan && !error && (
              <p className="error small">{tooManyColumnsMessage(schedulePlan)}</p>
            )}
            {data.schedule.date && (
              <label className="import-option">
                <input type="checkbox" checked={withDate} onChange={(e) => setWithDate(e.target.checked)} />
                {t(
                  `イベントの日付も取り込む（${data.schedule.date}。今は${current.scheduleDate ? ` ${current.scheduleDate}` : "決めていない"}）`,
                  `Also import the event date (${data.schedule.date}; currently ${current.scheduleDate || "not set"})`,
                )}
              </label>
            )}
          </Section>
        )}
        {data.settings && (
          <Section
            title={t("設定", "Settings")}
            checked={include.settings}
            onCheck={(v) => setInclude({ ...include, settings: v })}
            disabled={locked}
            preview={<SettingsPreview settings={data.settings} qrImage={data.qrImage} />}
          >
            <p className="muted small">
              {t(
                "今の設定を、取り込んだ内容に置き換えます（イベントの日付はそのまま）。写真の公開方法や参加者への公開も変わるので、選んだときだけ取り込みます。",
                "Replaces the current settings with the imported ones (the event date stays). This also changes how photos go public and what participants see, so it’s imported only when chosen.",
              )}
            </p>
          </Section>
        )}
        {progress && <p className="small">{progress}</p>}
        {error && <p className="error">{error}</p>}
        <div className="buttons">
          {finished ? (
            <button type="button" className="primary" onClick={props.onStopped}>
              {t("閉じる", "Close")}
            </button>
          ) : (
            <>
              <button type="button" onClick={props.onClose} disabled={running}>
                {t("キャンセル", "Cancel")}
              </button>
              <button
                type="button"
                className="primary"
                onClick={run}
                disabled={running || nothing || tooManyColumns || lockedSchedule}
              >
                {running ? t("取り込み中…", "Importing…") : t("取り込む", "Import")}
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** 種類ごとの欄。チェックで取り込むかを選び、中身の一覧と取り込み方を出す */
function Section(props: {
  title: string;
  checked: boolean;
  onCheck: (checked: boolean) => void;
  disabled: boolean;
  preview: ReactNode;
  children: ReactNode;
}) {
  return (
    <fieldset className="data-import-section" disabled={props.disabled}>
      <legend>
        <label className="import-option">
          <input type="checkbox" checked={props.checked} onChange={(e) => props.onCheck(e.target.checked)} />
          {props.title}
        </label>
      </legend>
      {props.checked && (
        <>
          <div className="table-wrap import-list">{props.preview}</div>
          {props.children}
        </>
      )}
    </fieldset>
  );
}

/** 追加か置き換えか（今あるものが無ければ選ばない） */
function ModeChoice(props: {
  name: string;
  noun: string;
  count: number;
  mode: Mode;
  onChange: (mode: Mode) => void;
  addNote: string;
  /** 置き換えを選んだときに添える注意 */
  replaceNote?: string;
}) {
  const t = useT();
  if (props.count === 0) return null;
  return (
    <div className="import-mode">
      <span className="small">
        {t(`今ある${props.noun}（${props.count} 件）は`, `The current ${props.noun} (${props.count}):`)}
      </span>
      <label>
        <input type="radio" name={props.name} checked={props.mode === "add"} onChange={() => props.onChange("add")} />
        {t("残して、後ろに追加する", "Keep them and add after")}
      </label>
      <label>
        <input
          type="radio"
          name={props.name}
          checked={props.mode === "replace"}
          onChange={() => props.onChange("replace")}
        />
        {t(`消して、取り込んだ${props.noun}に置き換える`, `Delete them and replace with the imported ${props.noun}`)}
      </label>
      {props.mode === "add" && <p className="muted small">{props.addNote}</p>}
      {props.mode === "replace" && props.replaceNote && <p className="error small">{props.replaceNote}</p>}
    </div>
  );
}
