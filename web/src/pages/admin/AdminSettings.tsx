import {
  type EventStateResponse,
  FAVORITE_LIMIT_MAX,
  type ModerationMode,
  POINTS_MAX,
  type QrImageResponse,
  type Settings,
  type SettingsResponse,
  TIE_BREAK_LABEL,
  TIE_BREAK_LABEL_EN,
} from "@partally/shared";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorMessage } from "../../api";
import { NumberField } from "../../components/NumberField";
import { PageTitle } from "../../components/PageTitle";
import { SortableList } from "../../components/SortableList";
import { SwitchField } from "../../components/SwitchField";
import { formatRecentTime } from "../../format";
import { useLang, useT } from "../../i18n";
import { type ImageDraft, ImageField } from "./ImageField";
import { ImageUploads, uploadQrImage } from "./prizeImage";

type Text = [ja: string, en: string];

const MODERATION_OPTIONS: { value: ModerationMode; label: Text; description: Text }[] = [
  {
    value: "pre",
    label: ["管理者が承認してから公開", "Public after an admin approves"],
    description: [
      "アップロードされた写真は「確認待ち」になり、承認するまで他の参加者には見えません。",
      "Uploaded photos are “Pending” and other participants can’t see them until approved.",
    ],
  },
  {
    value: "post",
    label: ["アップロードと同時に公開", "Public as soon as uploaded"],
    description: [
      "すぐに全員へ共有されます。不適切な写真は後から削除してください。",
      "Shared with everyone right away. Delete inappropriate photos afterwards.",
    ],
  },
];

type BooleanSetting = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

const PUBLISH_OPTIONS: {
  label: Text;
  description: Text;
  visible: BooleanSetting;
  hideNames: BooleanSetting;
  hidePoints: BooleanSetting;
}[] = [
  {
    label: ["ランキング", "the ranking"],
    description: ["今のポイントの高い順の順位と横棒です。", "Ranks and bars by current points."],
    visible: "rankingVisible",
    hideNames: "rankingHideNames",
    hidePoints: "rankingHidePoints",
  },
  {
    label: ["ポイントの推移（トレンド）", "the trend"],
    description: [
      "累計ポイントの推移の折れ線です（上位 10 人を色付き、ほかを灰色で表示）。",
      "Lines of total points over time (top 10 in color, others in gray).",
    ],
    visible: "trendVisible",
    hideNames: "trendHideNames",
    hidePoints: "trendHidePoints",
  },
];

export function AdminSettings() {
  const t = useT();
  const lang = useLang();
  const [settings, setSettings] = useState<Settings>();
  const [saved, setSaved] = useState<Settings>();
  const [error, setError] = useState<string>();
  /** 知らせ（日本語・英語。表示するときに言語を選ぶ） */
  const [message, setMessage] = useState<[ja: string, en: string]>();
  /** イベントを終了した時刻（読み込み中は undefined、終了していなければ null）。ホーム画面での発表の切り替えに使う */
  const [endedAt, setEndedAt] = useState<string | null>();
  const [eventError, setEventError] = useState<string>();
  /** QR コードのカードの画像（読み込み中は undefined。#413）。設定とは別に保存するが、「保存」は 1 つにまとめる */
  const [qrImage, setQrImage] = useState<ImageDraft>();
  const [savedQrImage, setSavedQrImage] = useState<ImageDraft>();
  const [processing, setProcessing] = useState(false);
  const [saving, setSaving] = useState(false);
  /** 保存し直すときに、同じ画像をアップロードし直さない */
  const [uploads] = useState(() => new ImageUploads(uploadQrImage));
  // 新しく選んだ画像の表示用 URL は、画面を離れるときにまとめて解放する
  const created = useRef<string[]>([]);
  useEffect(
    () => () => {
      for (const url of created.current) URL.revokeObjectURL(url);
    },
    [],
  );

  useEffect(() => {
    api<QrImageResponse>("GET", "/admin/settings/qr-image")
      .then((res) => {
        const image = { imageId: res.imageId, url: res.imageUrl };
        setQrImage(image);
        setSavedQrImage(image);
      })
      .catch((e) => setError(errorMessage(e)));
    api<SettingsResponse>("GET", "/admin/settings")
      .then((res) => {
        setSettings(res.settings);
        setSaved(res.settings);
      })
      .catch((e) => setError(errorMessage(e)));
    api<EventStateResponse>("GET", "/admin/event")
      .then((res) => setEndedAt(res.endedAt ?? null))
      .catch((e) => setEventError(errorMessage(e)));
  }, []);

  function update<K extends keyof Settings>(key: K, value: Settings[K]) {
    setSettings((prev) => (prev ? { ...prev, [key]: value } : prev));
    setMessage(undefined);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!settings || saving) return;
    setError(undefined);
    setMessage(undefined);
    setSaving(true);
    try {
      // ランキングの開始時刻は Ranking・Trend の画面で変えるので送らない（この画面を開いた後に変わっていても戻さない。#403）
      const { rankingFromTime: _rankingFromTime, ...changes } = settings;
      const res = await api<SettingsResponse>("PUT", "/admin/settings", changes);
      setSettings(res.settings);
      setSaved(res.settings);
      if (qrImage && qrImage !== savedQrImage) {
        await uploads.save(async () => {
          const imageId = qrImage.blob ? await uploads.idOf(qrImage.blob) : (qrImage.imageId ?? null);
          const image = await api<QrImageResponse>("PUT", "/admin/settings/qr-image", { imageId });
          const next = { imageId: image.imageId, url: image.imageUrl };
          setQrImage(next);
          setSavedQrImage(next);
        });
      }
      setMessage(["保存しました。", "Saved."]);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const changed = JSON.stringify(settings) !== JSON.stringify(saved) || qrImage !== savedQrImage;
  // 数値欄が空のときは NaN が入る
  const incomplete = settings !== undefined && Object.values(settings).some((v) => Number.isNaN(v));

  return (
    <section>
      {/* 項目が多くても保存できるよう、保存ボタンはスクロールしても画面の上に残るタイトルの行に置く */}
      <PageTitle en="Setting" ja="設定" className="settings-bar">
        {settings && (
          <button
            type="submit"
            form="settings-form"
            className="primary"
            disabled={!changed || incomplete || processing || saving}
          >
            {saving ? t("保存中…", "Saving…") : t("保存", "Save")}
          </button>
        )}
        {/* 保存の結果を読み上げるため、中身が空でも置いておく */}
        <div className="settings-status" role="status">
          {error && <p className="error">{error}</p>}
          {incomplete && (
            <p className="error">{t("空欄の項目に数値を入れてください。", "Enter numbers in the empty fields.")}</p>
          )}
          {message && <p className="small">{t(...message)}</p>}
        </div>
      </PageTitle>
      {!settings && !error && <p className="muted">{t("読み込み中…", "Loading…")}</p>}
      {settings && (
        <form id="settings-form" className="settings-form" onSubmit={save}>
          <div className="card settings">
            <h2>{t("写真の公開方法", "How photos go public")}</h2>
            {MODERATION_OPTIONS.map((o) => (
              <label key={o.value} className="radio">
                <input
                  type="radio"
                  name="moderation"
                  value={o.value}
                  checked={settings.moderation === o.value}
                  onChange={() => update("moderation", o.value)}
                />
                <span>
                  <strong>{t(...o.label)}</strong>
                  <span className="muted small">{t(...o.description)}</span>
                </span>
              </label>
            ))}
            <p className="muted small">
              {t("これからアップロードされる写真に適用されます。", "Applies to photos uploaded from now on.")}
            </p>
          </div>

          <div className="card settings">
            <h2>{t("ポイント", "Points")}</h2>
            <NumberField
              label={t("写真 1 枚が公開されたときのポイント", "Points per public photo")}
              value={settings.uploadPoints}
              max={POINTS_MAX}
              onChange={(v) => update("uploadPoints", v)}
            />
            <NumberField
              label={t("お気に入りに 1 回選ばれたときのポイント", "Points per favorite received")}
              value={settings.favoritePoints}
              max={POINTS_MAX}
              onChange={(v) => update("favoritePoints", v)}
            />
            <NumberField
              label={t(
                "お気に入りを 1 枚選んだときのポイント（選んだ人に入る）",
                "Points per favorite given (to the person who chose)",
              )}
              value={settings.favoriteGivenPoints}
              max={POINTS_MAX}
              onChange={(v) => update("favoriteGivenPoints", v)}
            />
            <SwitchField
              label={t("参加者のホーム画面にポイントを表示する", "Show points on participants’ home screen")}
              description={t(
                "オフにすると、参加者には自分のポイント・お気に入りに選ばれた数・写真ごとの ♥ の数が見えなくなります（発表まで伏せたいとき）。集計は続き、管理画面のユーザ一覧では見られます。",
                "When off, participants can’t see their points, favorites received or the ♥ count on photos (to keep them secret until the announcement). Counting continues, and you can see them in Users.",
              )}
              checked={settings.showPoints}
              onChange={(v) => update("showPoints", v)}
            />
            <SwitchField
              label={t("参加者のホーム画面にゲームの点数を表示する", "Show game points on participants’ home screen")}
              description={t(
                "オフにすると、参加者には自分のゲーム（クイズを含む）の点数と、点数が入ったもの（例: じゃんけん大会 優勝）が見えなくなります。合計のポイントにはゲームの点数も含まれます。",
                "When off, participants can’t see their game points (including quizzes) or what earned them (e.g. Rock-paper-scissors Winner). Total points still include game points.",
              )}
              checked={settings.showGamePoints}
              onChange={(v) => update("showGamePoints", v)}
            />
            <p className="muted small">
              {t(
                "ポイントは現在の設定で毎回計算します。変更すると、これまでの分も含めて全員のポイントが変わります。",
                "Points are always calculated with the current settings. Changing them changes everyone’s points, including past ones.",
              )}
            </p>
          </div>

          <div className="card settings">
            <h2>{t("お気に入り", "Favorites")}</h2>
            <SwitchField
              label={t("お気に入りの選択を受け付ける", "Accept favorites")}
              description={t(
                "オフにすると、お気に入りの追加・解除ができなくなります（締め切り）。付いたポイントは残ります。",
                "When off, favorites can’t be added or removed (closed). Points already given stay.",
              )}
              checked={settings.favoritesEnabled}
              onChange={(v) => update("favoritesEnabled", v)}
            />
            <NumberField
              label={t("1 人が選べるお気に入りの数", "Favorites per person")}
              value={settings.favoriteLimit}
              max={FAVORITE_LIMIT_MAX}
              onChange={(v) => update("favoriteLimit", v)}
            />
            <p className="muted small">
              {t(
                "減らしても選択済みのお気に入りはそのまま残り、上限を下回るまで新しく選べません。",
                "Lowering it keeps favorites already chosen; people can’t choose new ones until they’re below the limit.",
              )}
            </p>
          </div>

          <div className="card settings">
            <h2>{t("同じポイントのときの順位", "Ranking for equal points")}</h2>
            <p className="muted small">
              {t(
                "合計が同じ人は、上の項目から順に比べて順位を決めます（左の ⋮⋮ をドラッグするか ↑↓ で並べ替え）。ポイントの項目は多い人、登録順は先に登録した人が上です。同じなら次の項目で比べ、必ず別々の順位にします。景品もこの順位で渡します。",
                "People with the same total are compared by these items from the top (drag ⋮⋮ or use ↑↓ to reorder). For points, more is higher; for registration order, earlier is higher. If still equal, the next item is compared, so everyone gets a different rank. Prizes follow this order too.",
              )}
            </p>
            <SortableList
              items={settings.tieBreakOrder}
              label={(key) => (lang === "en" ? capitalize(TIE_BREAK_LABEL_EN[key]) : TIE_BREAK_LABEL[key])}
              onChange={(order) => update("tieBreakOrder", order)}
            />
          </div>

          <div className="card settings">
            <h2>{t("参加者への公開", "What participants can see")}</h2>
            {PUBLISH_OPTIONS.map((o) => (
              <fieldset key={o.visible} className="publish-option">
                <SwitchField
                  label={t(`参加者に${o.label[0]}を見せる`, `Show ${o.label[1]} to participants`)}
                  description={t(...o.description)}
                  checked={settings[o.visible]}
                  onChange={(v) => update(o.visible, v)}
                />
                <div className="publish-sub">
                  <SwitchField
                    label={t("名前を伏せる（全員を「???」と表示）", "Hide names (show everyone as “???”)")}
                    checked={settings[o.hideNames]}
                    disabled={!settings[o.visible]}
                    onChange={(v) => update(o.hideNames, v)}
                  />
                  <SwitchField
                    label={t(
                      "ポイントを伏せる（棒・線の形だけを見せる）",
                      "Hide points (show only the shape of bars and lines)",
                    )}
                    checked={settings[o.hidePoints]}
                    disabled={!settings[o.visible]}
                    onChange={(v) => update(o.hidePoints, v)}
                  />
                </div>
              </fieldset>
            ))}
            <fieldset className="publish-option">
              <SwitchField
                label={t("参加者に景品を見せる", "Show prizes to participants")}
                description={t(
                  "何位で何がもらえるかの一覧です（景品は Prize で登録）。ランキングも見せていれば、各行にその順位の景品を添えます。",
                  "A list of what each position gets (register prizes in Prize). If the ranking is shown too, each row shows its prize.",
                )}
                checked={settings.prizesVisible}
                onChange={(v) => update("prizesVisible", v)}
              />
            </fieldset>
            <fieldset className="publish-option">
              <SwitchField
                label={t("参加者にスケジュールを見せる", "Show the schedule to participants")}
                description={t(
                  "進行表です（Schedule で作成）。今の時間の項目に「いま」を付けて見せます。",
                  "The program (made in Schedule). The current item is marked “Now”.",
                )}
                checked={settings.scheduleVisible}
                onChange={(v) => update("scheduleVisible", v)}
              />
            </fieldset>
            <fieldset className="publish-option">
              <SwitchField
                label={t("参加者にゲームの結果を見せる", "Show game results to participants")}
                description={t(
                  "終了したラウンドごとに、中のゲームの正解と、自分の答えと結果、優勝などに入った人を見せます（点数は見せません）。ラウンドに入っていないゲームと、開催中のラウンドは見せません。イベントを終了した後の振り返りなどに使えます。",
                  "For each ended round, shows each game’s answer, each participant’s own answer and result, and who placed (no points). Games outside rounds and rounds still in progress aren’t shown. Useful for looking back after the event ends.",
                )}
                checked={settings.gameResultsVisible}
                onChange={(v) => update("gameResultsVisible", v)}
              />
            </fieldset>
            <p className="muted small">
              {t(
                "参加者の画面の「イベント情報」タブに出ます。合計と順位は、写真・お気に入り・クイズのすべてのポイントで計算します。ホーム画面でポイントを表示しない設定でも、ここで「ポイントを伏せる」にしない限り、ポイントは見えます。",
                "Shown in the “Event info” tab on participants’ screens. Totals and ranks use all points from photos, favorites and games. Even if points are hidden on the home screen, they’re visible here unless “Hide points” is on.",
              )}
            </p>
          </div>

          <div className="card settings">
            <h2>{t("参加者のログイン", "Participant login")}</h2>
            <fieldset className="publish-option">
              <SwitchField
                label={t("参加者のログインを止める", "Close participant login")}
                description={t(
                  "オンにして保存すると、QR コードからの登録・ログインも、ログインしたままの参加者の画面も使えなくなり、参加者の画面には「受付を終了しました」とだけ出ます。写真・ランキング・ゲームの結果などのデータは消えず、管理画面はそのまま使えます。オフに戻すと、ログインし直さずに元どおり使えます。",
                  "When on and saved, participants can’t register or log in from QR codes, and logged-in participants can’t use their screens either; they only see “Closed”. Data such as photos, rankings and game results is kept, and the admin screens still work. Turn it off to let participants back in without logging in again.",
                )}
                checked={settings.participantLoginClosed}
                onChange={(v) => update("participantLoginClosed", v)}
              />
            </fieldset>
          </div>

          {qrImage && (
            <div className="card settings">
              <h2>{t("QR コードのカード", "QR code cards")}</h2>
              <p className="muted small">
                {t(
                  "QR の印刷で、名刺サイズのカードの左半分に入れる画像（イベントのロゴなど）です。切り抜かずに全体が入ります。登録しなければ、QR コードだけのカードになります。",
                  "An image (such as the event logo) for the left half of the business-card-sized QR cards. It’s fitted without cropping. Without an image, cards show only the QR code.",
                )}
              </p>
              <ImageField
                label={t("カードの画像", "Card image")}
                variant="qr"
                image={qrImage}
                onChange={(next) => {
                  // 差し替え・外した、新しく選んだ画像の表示用 URL はすぐ解放する
                  if (qrImage.blob && qrImage.url) URL.revokeObjectURL(qrImage.url);
                  // 登録していないまま選び直して外したときは、変えていないことにする
                  setQrImage(!next.url && !savedQrImage?.url ? savedQrImage : next);
                  setMessage(undefined);
                }}
                onPicked={(url) => created.current.push(url)}
                onProcessing={setProcessing}
                disabled={saving}
              />
            </div>
          )}
        </form>
      )}
      <EventEndCard endedAt={endedAt} loadError={eventError} settings={settings} update={update} />
    </section>
  );
}

/**
 * イベントの終了の様子と、ホーム画面での発表の設定。終了・取り消しのボタンは結果発表（Result）の画面にある（#470）
 */
function EventEndCard({
  endedAt,
  loadError: error,
  settings,
  update,
}: {
  endedAt: string | null | undefined;
  loadError?: string;
  settings?: Settings;
  update: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
}) {
  const t = useT();

  return (
    <div className="card settings event-end">
      <h2>{t("イベントの終了", "End of event")}</h2>
      {endedAt === undefined && !error && <p className="muted">{t("読み込み中…", "Loading…")}</p>}
      {endedAt === null && (
        <p className="muted small">
          {t("イベントの終了は、", "End the event on the ")}
          <Link to="/admin/result">{t("結果発表（Result）", "Result")}</Link>
          {t(
            "の画面で行います。押すと、順位の推移の再生に続けて 1〜5 位を発表します。",
            " screen. Pressing it replays the ranking and then announces the top 5.",
          )}
        </p>
      )}
      {endedAt && (
        <p>
          <strong>{t(`${formatRecentTime(endedAt)} に終了しました`, `Ended at ${formatRecentTime(endedAt)}`)}</strong>
          <span className="muted small">
            {t("（取り消しは", " (undo it on the ")}
            <Link to="/admin/result">{t("結果発表（Result）", "Result")}</Link>
            {t("の画面で）", " screen)")}
          </span>
        </p>
      )}
      {error && <p className="error">{error}</p>}
      {settings && (
        <div className="home-standing">
          <h3>{t("ホーム画面での発表", "Announce on the home screen")}</h3>
          <p className="muted small">
            {endedAt
              ? t(
                  "オンにして上の「保存」を押すと、参加者それぞれのホーム画面に出ます。順位は終了した時点のポイントで決まり、景品と同じく、紐づけを解除した人を除いて数えます。",
                  "Turn on and press “Save” above to show it on each participant’s home screen. Ranks use the points when the event ended and, like prizes, skip unlinked people.",
                )
              : t(
                  "オンにして保存しておくと、イベントを終了したときに、参加者それぞれのホーム画面に続けて出ます（終了するまでは出ません）。順位を確かめてから発表したいときは、終了する前にオフにして保存してください。",
                  "If these are on and saved, they appear on each participant’s home screen as soon as the event ends (not before). To check the ranks first, turn them off and save before ending.",
                )}
          </p>
          <SwitchField
            label={t("参加者のホーム画面に自分の順位を表示する", "Show each participant’s rank on their home screen")}
            checked={settings.homeRankVisible}
            onChange={(v) => update("homeRankVisible", v)}
          />
          <SwitchField
            label={t(
              "参加者のホーム画面に自分の順位の景品（画像・名前）を表示する",
              "Show the prize for their rank (image and name) on their home screen",
            )}
            checked={settings.homePrizeVisible}
            onChange={(v) => update("homePrizeVisible", v)}
          />
          <SwitchField
            label={t(
              "イベントを終了したとき、順位の推移の再生とクラッカーの演出で発表する",
              "When the event ends, announce with a replay of the ranking and confetti",
            )}
            description={t(
              "参加者のホームで、全員の順位の移り変わりを約 20 秒再生してから、自分の順位を紙吹雪と一緒に出します（音は出ません）。ほかの人の名前と順位も見えます。名前・ポイントは「ポイントの推移」の伏せる設定に従います。自分の順位を表示するときだけ使えます。",
              "Participants’ home screens replay everyone’s ranking for about 20 seconds, then show their own rank with confetti (no sound). Others’ names and ranks are visible too; names and points follow the trend’s hide settings. Only available when ranks are shown.",
            )}
            checked={settings.homeRaceVisible}
            disabled={!settings.homeRankVisible}
            onChange={(v) => update("homeRaceVisible", v)}
          />
        </div>
      )}
    </div>
  );
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
