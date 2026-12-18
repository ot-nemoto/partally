// ログイン前の画面のタイトルに、管理画面の見出しと同じ英字の書体を使う
import "@fontsource/righteous/latin-400.css";
import {
  type CurrentGameDto,
  type CurrentGameResponse,
  type EventAnnouncement,
  gameBannerText,
  type MeResponse,
  type Rules,
  roundBannerText,
  type UserDto,
} from "@partally/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useOutletContext } from "react-router-dom";
import { ApiError, api, errorMessage } from "../api";
import { useAutoRefresh } from "../hooks/useAutoRefresh";
import { LanguageSwitch, useLang, useT } from "../i18n";
import { UserSwitch } from "./UserSwitch";

/** 開催・確定にすぐ気づけるよう、表示中はこの間隔で開催中のゲームを確認する（文字だけの小さな通信） */
const GAME_REFRESH_MS = 5_000;
/** 参加者のログインを止めている間に、止めるのをやめたかを確かめる間隔（#490） */
const CLOSED_RECHECK_MS = 30_000;
/**
 * イベントの終了・発表に気づいてから取り直すまでの、ばらつきの幅。全員の画面が同時に気づくので、
 * 取り直し（自分の情報と、重い順位の計算）が一斉に重ならないようにする（#435）
 */
const ANNOUNCEMENT_SPREAD_MS = 5_000;

/** 終了と発表の状態を比べるための文字列。終了していなければ空（発表の設定は、終了した後だけ効く） */
const announcementKey = (e: EventAnnouncement) =>
  e.endedAt ? [e.endedAt, e.homeRankVisible, e.homePrizeVisible, e.homeRaceVisible === true].join("|") : "";

export interface ParticipantContext {
  user: UserDto;
  /** ポイントやお気に入りのルール（管理画面の設定） */
  rules: Rules;
  /** アップロード数などを取り直す */
  reloadUser: () => void;
  /** API の応答で受け取った最新のユーザ情報に差し替える */
  setUser: (user: UserDto) => void;
  /** 開催中のゲーム（ラウンドなら出す順の全問。無ければ空、確認前は undefined） */
  games: CurrentGameDto[] | undefined;
  /** 開催中のラウンド（1 問だけのときは無い） */
  round?: { roundId: string; name: string };
  /** 開催中のラウンドに制限時間があれば、その時刻（#380。1 問ずつ出すラウンドでは、今の問題が終わる時刻） */
  endsAt?: string;
  /** 1 問ずつ出すラウンドで、時間になって答えを出している間だけ、次の問題を出す時刻（#482） */
  revealEndsAt?: string;
  /** 答えの応答で受け取った最新のゲームに差し替える */
  setGame: (game: CurrentGameDto) => void;
  /** 開催中のゲームを読み直す */
  refreshGames: () => Promise<void>;
}

export function useParticipant() {
  return useOutletContext<ParticipantContext>();
}

type State =
  | { kind: "loading" }
  | { kind: "guest" }
  | { kind: "user"; user: UserDto; rules: Rules }
  /** 幹事が参加者のログインを止めている（#490） */
  | { kind: "closed" }
  | { kind: "error"; message: string };

/** 参加者向け画面の共通レイアウト。/api/me で写真用 Cookie も更新される */
export function ParticipantLayout() {
  const [state, setState] = useState<State>({ kind: "loading" });
  /** 表示中の参加者。読み直したら別の人になっていた（端末で覚えているほかの人に切り替わった）ときに気づくため */
  const shownUserId = useRef<string | undefined>(undefined);
  /** 参加者の画面を表示しているか（描画のたびに今の状態に合わせる） */
  const loggedIn = useRef(false);
  loggedIn.current = state.kind === "user";

  /**
   * 自分の情報を読み直す。今の参加者が使えなくなっていたら（紐づけ解除など）、サーバがこの端末で覚えている
   * ほかの参加者に切り替えて返すので、そのときは表示中の情報をすべてその人のものにするため画面を開き直す。
   * 通信やサーバのエラーで画面全体をエラーの表示にするのは、参加者の画面を表示していないとき（初めて読むときなど）だけ。
   * 表示している間の読み直し（ホームを開いたときなど）で電波が切れても、撮影のボタンや送信待ちの写真が消えないよう、
   * 表示はそのままにする
   */
  const loadMe = useCallback(
    () =>
      api<MeResponse>("GET", "/me")
        .then((res) => {
          if (shownUserId.current && shownUserId.current !== res.user.userId) {
            window.location.reload();
            return;
          }
          shownUserId.current = res.user.userId;
          setState({ kind: "user", user: res.user, rules: res.rules });
        })
        .catch((e) => {
          if (e instanceof ApiError && e.status === 401) {
            setState({ kind: "guest" });
            return;
          }
          // 幹事が参加者のログインを止めている間は、案内だけを出す（#490。表示していた情報も隠す）
          if (e instanceof ApiError && e.code === "login_closed") {
            setState({ kind: "closed" });
            return;
          }
          if (!loggedIn.current) {
            // 止めている間の確かめ直しが通信エラーになっても、案内のままにして確かめ続ける（#490）
            setState((prev) => (prev.kind === "closed" ? prev : { kind: "error", message: errorMessage(e) }));
            return;
          }
          // 表示を保つために捨てたエラーも、不具合に気づけるようコンソールには残す
          console.warn("自分の情報を読み直せなかったので、今の表示のままにします", e);
        }),
    [],
  );
  const reloadUser = useCallback(() => void loadMe(), [loadMe]);

  useEffect(reloadUser, [reloadUser]);

  const setUser = useCallback(
    (user: UserDto) => setState((prev) => (prev.kind === "user" ? { ...prev, user } : prev)),
    [],
  );

  const [current, setCurrent] = useState<Pick<CurrentGameResponse, "games" | "round" | "endsAt" | "revealEndsAt">>();
  // 答えと確認のたびに増やす。確認の途中で答えたり、後から送った確認が先に返ったりしたら、
  // 古い応答で上書きしない（遅い通信で確定前の応答が後から届き、お知らせが戻るのを防ぐ）
  const gameVersion = useRef(0);
  const setGame = useCallback((next: CurrentGameDto) => {
    gameVersion.current++;
    setCurrent((prev) => prev && { ...prev, games: prev.games.map((g) => (g.gameId === next.gameId ? next : g)) });
  }, []);
  /** 表示中の、終了と発表の状態（描画のたびに今の状態に合わせる） */
  const shownAnnouncement = useRef("");
  shownAnnouncement.current =
    state.kind === "user" ? announcementKey({ ...state.rules, endedAt: state.rules.eventEndedAt }) : "";
  const announcementTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(announcementTimer.current), []);
  /** 幹事がイベントを終了した・順位や景品を発表した（取り消した）ら、開いたままでも自分の情報を取り直して画面に出す（#435） */
  const checkAnnouncement = useCallback(
    (event: EventAnnouncement) => {
      if (announcementKey(event) === shownAnnouncement.current) {
        clearTimeout(announcementTimer.current);
        announcementTimer.current = undefined;
        return;
      }
      // 取り直しを待っている間に次の確認が来ても、延ばさない
      announcementTimer.current ??= setTimeout(() => {
        announcementTimer.current = undefined;
        reloadUser();
      }, Math.random() * ANNOUNCEMENT_SPREAD_MS);
    },
    [reloadUser],
  );
  const refreshGame = useCallback(async () => {
    if (!loggedIn.current) return;
    const version = ++gameVersion.current;
    await api<CurrentGameResponse>("GET", "/game/current")
      .then((res) => {
        // 前の版の API（games が無い）でも 1 問として読む
        if (gameVersion.current === version) {
          setCurrent({
            games: res.games ?? (res.game ? [res.game] : []),
            round: res.round,
            endsAt: res.endsAt,
            revealEndsAt: res.revealEndsAt,
          });
          // 開催中のゲームがある間と、前の版の API では付いていない
          if (res.event) checkAnnouncement(res.event);
        }
      })
      .catch((e) => {
        // ログインが切れたら、自分の情報を読み直す（この端末で覚えているほかの参加者がいれば、その人に切り替わる。
        // いなければ案内の画面になり、確認も止まる）。通信エラーは次の確認に任せる
        if (e instanceof ApiError && e.status === 401) reloadUser();
        // 幹事が参加者のログインを止めたら、開いたままの画面も案内に変える（#490）
        if (e instanceof ApiError && e.code === "login_closed") setState({ kind: "closed" });
      });
  }, [reloadUser, checkAnnouncement]);
  useEffect(() => {
    if (state.kind === "user") void refreshGame();
  }, [state.kind, refreshGame]);
  useAutoRefresh(refreshGame, GAME_REFRESH_MS);
  // 止めている間も、ときどき確かめ、止めるのをやめたら元の画面に戻す（#490）
  useEffect(() => {
    if (state.kind !== "closed") return;
    const timer = setInterval(reloadUser, CLOSED_RECHECK_MS);
    return () => clearInterval(timer);
  }, [state.kind, reloadUser]);

  // ゲームと、イベントの終了・発表（#435）以外は自動では取り直さない。最新にするときは、ブラウザで画面を下に引っ張って読み込み直す（#294）
  const location = useLocation();
  const t = useT();
  const lang = useLang();

  if (state.kind === "loading") return <main className="page muted">{t("読み込み中…", "Loading…")}</main>;
  if (state.kind === "error") {
    return (
      <main className="page">
        <p className="error">{state.message}</p>
      </main>
    );
  }
  if (state.kind === "closed") {
    return (
      <main className="page">
        <div className="lang-row">
          <LanguageSwitch />
        </div>
        <section className="card guest-card login-closed">
          <h1 className="guest-title gradient-title" lang="en">
            partally
          </h1>
          <p>
            {t("受付を終了しました。ご参加ありがとうございました。", "This event is closed. Thank you for joining!")}
          </p>
        </section>
      </main>
    );
  }
  if (state.kind === "guest") {
    return (
      <main className="page">
        <div className="lang-row">
          <LanguageSwitch />
        </div>
        <section className="card guest-card">
          <h1 className="guest-title gradient-title" lang="en">
            partally
          </h1>
          <p>
            {t(
              "配布された QR コードをスマホのカメラで読み込んでください。",
              "Scan the QR code you were given with your phone’s camera.",
            )}
          </p>
        </section>
        <p className="small privacy-link">
          <Link to="/privacy">{t("データの扱い", "How we handle your data")}</Link>
        </p>
      </main>
    );
  }

  const games = current?.games ?? [];
  const banner =
    games.length === 0 || location.pathname === "/game"
      ? undefined
      : current?.round
        ? roundBannerText(current.round, games, lang)
        : gameBannerText(games[0]!, lang);

  return (
    <div className="participant">
      <main className="page">
        {/* 上の段：参加者の切り替え（2 人以上覚えているとき。すべての画面）と、ホームでは言語の切り替え */}
        <div className="top-row">
          <UserSwitch />
          {location.pathname === "/" && <LanguageSwitch />}
        </div>
        {/* イベントを終了した後は、ポイントの集計が止まったことを知らせる（受付は続く） */}
        {state.rules.eventEndedAt && (
          <p className="event-ended" role="status">
            {t(
              "イベントは終了しました。ポイントの集計は終わりました。",
              "The event has ended. Points are no longer counted.",
            )}
          </p>
        )}
        {banner && (
          <Link to="/game" className="quiz-banner">
            <strong>{banner.title}</strong>
            <span className="quiz-banner-sub">{banner.note}</span>
          </Link>
        )}
        <Outlet
          context={
            {
              user: state.user,
              rules: state.rules,
              reloadUser,
              setUser,
              games: current?.games,
              round: current?.round,
              endsAt: current?.endsAt,
              revealEndsAt: current?.revealEndsAt,
              setGame,
              refreshGames: refreshGame,
            } satisfies ParticipantContext
          }
        />
      </main>
      <nav className="tabbar">
        <NavLink to="/" end>
          {t("ホーム", "Home")}
        </NavLink>
        <NavLink to="/gallery">{t("みんなの写真", "Everyone")}</NavLink>
        <NavLink to="/mine">{t("自分の写真", "My photos")}</NavLink>
        {/* ランキング・推移は管理画面で見せる設定にしたときだけ出す */}
        {(state.rules.rankingVisible ||
          state.rules.trendVisible ||
          state.rules.prizesVisible ||
          state.rules.scheduleVisible ||
          state.rules.gameResultsVisible) && <NavLink to="/standings">{t("イベント情報", "Event info")}</NavLink>}
      </nav>
    </div>
  );
}
