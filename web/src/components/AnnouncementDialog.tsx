import { type AnnouncementRaceResponse, ordinal, type PrizeDto } from "@partally/shared";
import { useEffect, useRef, useState } from "react";
import { useLang, useT } from "../i18n";
import { Confetti } from "./Confetti";
import { Modal } from "./Modal";
import { PrizeImage } from "./PrizeChips";
import { RankingRace } from "./RankingRace";

/** 視差効果を減らす設定の端末か（再生と紙吹雪を省き、結果だけを出す） */
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/**
 * イベントを終了したときの、ホームでの順位の発表（#460）。順位の推移を再生し、出そろったら自分の順位を
 * 紙吹雪と一緒に出す。視差効果を減らす設定の端末では、動かさずに最後の並びと順位を出し、紙吹雪も出さない。
 * 推移を読めなかったとき（race が無い）は、順位だけを出す
 */
export function AnnouncementDialog({
  race,
  rank,
  prizes,
  onClose,
}: {
  race?: AnnouncementRaceResponse;
  rank: number;
  /** 自分の順位の景品（景品の発表がオフなら無い） */
  prizes?: PrizeDto[];
  onClose: () => void;
}) {
  const t = useT();
  const lang = useLang();
  const [motion] = useState(() => !reducedMotion());
  const [phase, setPhase] = useState<"race" | "result">(race && motion ? "race" : "result");
  /** 「もう一度見る」で再生し直す */
  const [round, setRound] = useState(0);
  // 結果に変わったら「閉じる」にフォーカスを移す（押した「飛ばす」が消えて、フォーカスが外れないように）
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (phase === "result") closeRef.current?.focus();
  }, [phase]);

  return (
    <Modal className="dialog announce-dialog" label={t("結果発表", "Results")} onClose={onClose}>
      <div className="card">
        <div className="announce-head">
          <h2>{t("結果発表", "Results")}</h2>
          {phase === "race" && (
            <button type="button" onClick={() => setPhase("result")}>
              {t("飛ばす", "Skip")}
            </button>
          )}
        </div>
        {phase === "race" && race ? (
          <div className="race-scroll">
            <RankingRace
              key={round}
              data={race}
              me={race.me}
              hidePoints={race.hidePoints}
              onDone={() => setPhase("result")}
            />
          </div>
        ) : (
          <>
            {race && !motion && (
              <div className="race-scroll short">
                <RankingRace data={race} me={race.me} hidePoints={race.hidePoints} still />
              </div>
            )}
            <div className="announce-result" role="status">
              {motion && <Confetti />}
              <p className="announce-you">{t("あなたは", "You placed")}</p>
              <p className="announce-rank">{lang === "en" ? ordinal(rank) : `${rank} 位`}</p>
              {prizes && prizes.length > 0 && (
                <ul className="home-prizes">
                  {prizes.map((p) => (
                    <li key={p.prizeId}>
                      <PrizeImage prize={p} />
                      <span className="home-prize-name">{p.name}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
        {phase === "result" && (
          <div className="buttons">
            {race && motion && (
              <button
                type="button"
                onClick={() => {
                  setRound((r) => r + 1);
                  setPhase("race");
                }}
              >
                {t("もう一度見る", "Watch again")}
              </button>
            )}
            <button ref={closeRef} type="button" className="primary" data-autofocus onClick={onClose}>
              {t("閉じる", "Close")}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
