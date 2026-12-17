import { DEVICE_ACCOUNTS_MAX } from "@partally/shared";
import type { ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { LanguageSwitch, useT } from "../i18n";

/**
 * 参加者向けの「データの扱い」（#291）。参加者のデータを、何を集め、誰に何が見え、いつ消すかを説明する。
 * ログインしていなくても開ける（QR を読み込んで登録する前に読めるように）。
 * 書いてある内容は今の動きに合わせている。動きを変えたら、ここも直す（docs/spec.md の「データの扱い」）
 */
export function Privacy() {
  const t = useT();
  const navigate = useNavigate();
  const location = useLocation();
  // アプリの中から来たときだけ戻る。別のタブで開いたときや、URL を直接開いたとき（ほかのサイトから来たときを含む）はトップへ
  const back = () => (location.key === "default" ? navigate("/") : navigate(-1));

  return (
    <main className="page privacy">
      <div className="lang-row">
        <LanguageSwitch />
      </div>
      <section className="card">
        <h1>{t("データの扱い", "How we handle your data")}</h1>
        <p>
          {t(
            "このアプリで、あなたのデータを何に使い、誰に見え、いつ消すかをまとめています。",
            "This page explains what data this app keeps about you, who can see it, and when it is deleted.",
          )}
        </p>
      </section>

      <Section title={t("集めるもの", "What we keep")}>
        <li>
          {t(
            "登録のときに入れたお名前と、自動で付く「二つ名」",
            "The name you enter when registering, and the title (二つ名) you are given",
          )}
        </li>
        <li>
          {t(
            "暗証番号。そのままは保存せず、照合のための形に変えて保存します。幹事にも見えません",
            "Your PIN. It is not stored as is, only in a form used to check it. The organizers can’t see it either",
          )}
        </li>
        <li>
          {t(
            "あなたが送った写真、お気に入りに選んだ写真、ゲームの答え",
            "Photos you send, photos you choose as favorites, and your game answers",
          )}
        </li>
      </Section>

      <Section title={t("写真", "Photos")}>
        <li>
          {t(
            "写真はスマホの中で縮小して送ります。そのとき、位置情報などの撮影情報は消えるので、送りません",
            "Photos are resized on your phone before sending. Location and other camera details are removed, so they are not sent",
          )}
        </li>
        <li>
          {t(
            "幹事の確認待ちの写真は、あなたと幹事にしか見えません",
            "Photos waiting for review can only be seen by you and the organizers",
          )}
        </li>
        <li>
          {t(
            "公開された写真は、参加者みんなに、あなたのお名前と一緒に見えます",
            "Public photos can be seen by all participants, together with your name",
          )}
        </li>
        <li>
          {t(
            "幹事が公開しなかった写真や削除した写真は、ほかの参加者には見えません",
            "Photos the organizers reject or delete can’t be seen by other participants",
          )}
        </li>
      </Section>

      <Section title={t("ほかの参加者に見えるもの", "What other participants can see")}>
        <li>
          {t(
            "ランキングなどを公開したとき：お名前・二つ名・ポイント（幹事がお名前やポイントを伏せることもあります）",
            "When rankings are shown: your name, title, and points (the organizers may hide names or points)",
          )}
        </li>
        <li>
          {t(
            "投票のゲームでは、投票先を選べるように、参加者のお名前と二つ名の一覧が出ます",
            "In vote games, a list of participants’ names and titles is shown so people can choose",
          )}
        </li>
        <li>
          {t(
            "代表チャレンジのゲームでは、回答者に選ばれると、お名前と二つ名が参加者全員の画面に出ます（立候補しただけの人と観客のお名前は出ません）",
            "In challenge games, if you’re chosen as the responder, your name and title are shown to all participants (names of other volunteers and the audience aren’t shown)",
          )}
        </li>
        <li>
          {t(
            "ゲームの結果を公開したとき：ゲームごとに、点数が入った人のお名前と二つ名（優勝などの枠、上位の順位、合言葉に正解した人、抽選の当選、票が入った人など。クイズ・ドボン・多数決・数値予想では出ません）と、正解。代表チャレンジでは、回答者のお名前と二つ名、その答えが正解だったか。多数決では選択肢ごとの人数、数値予想では全員の答えた数（誰の答えかは出ません）",
            "When game results are shown: for each game, the names and titles of people who got points (such as winners, top ranks, people who found the keyword, lottery winners, or people who got votes; not for quiz, bust, majority or number games), and the correct answer. For challenge games, the responder’s name and title and whether the answer was correct. For majority games, how many people chose each option, and for number games, everyone’s numbers (without saying whose)",
          )}
        </li>
        <li>
          {t(
            "誰がお気に入りに選んだか、写真に付いたお気に入りの数、ゲームで何と答えたか、投票で誰に入れたかは、ほかの参加者には見えません（ただし、ゲームの結果に名前が出ると、点数が入る答えをしたことは分かります。ポイントの推移を公開しているときは、同じ時刻の点数の動きから、誰が誰の写真を選んだか推測できることがあります。お気に入りの数は、ポイントを見せる設定のとき、写真を送った本人に見えます）",
            "Other participants can’t see who chose a favorite, how many favorites a photo has, what you answered in games, or who you voted for (though if your name appears in game results, others can tell your answer earned points; when the points history is shown, others may guess who chose whose photo from points that change at the same moment; when points are shown, the person who sent a photo can see its favorite count)",
          )}
        </li>
      </Section>

      <Section title={t("幹事に見えるもの", "What the organizers can see")}>
        <li>
          {t(
            "参加者の一覧（お名前・二つ名・ポイントとその内訳）",
            "The list of participants (names, titles, and points with their breakdown)",
          )}
        </li>
        <li>{t("確認待ちを含む、すべての写真", "All photos, including those waiting for review")}</li>
        <li>{t("ゲームの答え（投票で誰に入れたかを含む）", "Game answers (including who you voted for)")}</li>
      </Section>

      <Section title={t("スマホに残すもの", "What is kept on your phone")}>
        <li>
          {t(
            `ログインの情報（Cookie。30 日間）と、この端末で使う参加者の一覧（${DEVICE_ACCOUNTS_MAX} 人まで）。写真を見るための Cookie（12 時間）`,
            `Login information (a cookie, for 30 days) and the list of people using this phone (up to ${DEVICE_ACCOUNTS_MAX}), and a cookie for viewing photos (12 hours)`,
          )}
        </li>
        <li>{t("表示の言語", "Your display language")}</li>
        <li>
          {t(
            "撮った・選んだ写真は、送り終えるまでスマホに置きます（電波が悪いときや、ログインが切れているときは、送れるまで残ります。読めなくなった写真や、5 回断られた写真は捨てます）",
            "Photos you take or choose are kept on your phone until they are sent (if the signal is weak or you are logged out, they stay until they can be sent; photos that can no longer be read or are refused 5 times are discarded)",
          )}
        </li>
      </Section>

      <Section title={t("使わないもの", "What we don’t use")}>
        <li>
          {t(
            "広告や、アクセスを解析するための外部のサービスは使いません",
            "We don’t use advertising or outside services that analyze your visits",
          )}
        </li>
      </Section>

      <Section title={t("消すとき", "When data is deleted")}>
        <li>
          {t(
            "イベントが終わったら、運営がデータをまとめて消します（写真も含みます）",
            "After the event, the organizers delete all the data together (including photos)",
          )}
        </li>
        <li>
          {t(
            "写真は、幹事に声をかければ、イベントの途中でも消してもらえます。お名前は幹事が変えられます。お名前・ゲームの答え・お気に入りを一人分だけ消すことはできないので、イベントの後にまとめて消します",
            "Photos can be deleted by the organizers during the event if you ask. The organizers can also change your name. Your name, game answers, and favorites can’t be deleted one person at a time, so they are deleted together after the event",
          )}
        </li>
        <li>
          {t(
            "分からないことがあるときは、幹事に声をかけてください",
            "If you have any questions, please ask the organizers",
          )}
        </li>
      </Section>

      <button type="button" onClick={back}>
        {t("戻る", "Back")}
      </button>
    </main>
  );
}

function Section(props: { title: string; children: ReactNode }) {
  return (
    <section className="card">
      <h2>{props.title}</h2>
      <ul>{props.children}</ul>
    </section>
  );
}
