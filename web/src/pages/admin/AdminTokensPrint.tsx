import type { QrImageResponse, TokenDto, TokensResponse } from "@partally/shared";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ApiError, api, errorMessage } from "../../api";
import { useT } from "../../i18n";

interface Card {
  token: TokenDto;
  /** QR コードの SVG を data URL にしたもの（拡大・印刷しても粗くならない） */
  src: string;
}

/** A4 縦の 1 枚に並べるカードの数（2 列×5 段） */
const CARDS_PER_SHEET = 10;

/**
 * 名刺サイズ（91×55mm）のカードを A4 に並べた印刷用ページ。ブラウザの印刷機能で PDF 化・印刷する。
 * カードの右半分に QR コード、左半分に設定で登録した画像（ロゴなど）を入れる。画像が無ければ QR コードを中央に置く（#413）
 */
export function AdminTokensPrint() {
  const t = useT();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const onlyUnbound = params.get("filter") === "unbound";
  const [cards, setCards] = useState<Card[]>();
  const [error, setError] = useState<string>();
  /** カードの画像の URL。登録していなければ undefined */
  const [image, setImage] = useState<string>();
  const [imageError, setImageError] = useState(false);

  useEffect(() => {
    (async () => {
      const [{ tokens }, qrImage] = await Promise.all([
        api<TokensResponse>("GET", "/admin/tokens"),
        api<QrImageResponse>("GET", "/admin/settings/qr-image"),
      ]);
      // 画像が出る前に印刷しないよう、読み終えてからカードを出す。読めなければ、知らせて QR コードだけで印刷できるようにする
      if (qrImage.imageUrl) {
        const preload = new Image();
        preload.src = qrImage.imageUrl;
        try {
          await preload.decode();
          setImage(qrImage.imageUrl);
        } catch {
          setImageError(true);
        }
      }
      const targets = onlyUnbound ? tokens.filter((t) => t.status === "unbound") : tokens;
      const rendered = await Promise.all(
        targets.map(async (token) => ({
          token,
          src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
            await QRCode.toString(`${location.origin}/q/${token.token}`, {
              type: "svg",
              errorCorrectionLevel: "M",
              margin: 1,
            }),
          )}`,
        })),
      );
      setCards(rendered);
    })().catch((e) => {
      if (e instanceof ApiError && e.status === 401) navigate("/admin/login", { replace: true });
      else setError(errorMessage(e));
    });
  }, [onlyUnbound, navigate]);

  const sheets = Array.from({ length: Math.ceil((cards?.length ?? 0) / CARDS_PER_SHEET) }, (_, i) =>
    cards!.slice(i * CARDS_PER_SHEET, (i + 1) * CARDS_PER_SHEET),
  );

  return (
    <main className="print-page">
      <div className="no-print print-toolbar">
        <span>
          {onlyUnbound
            ? t(`未使用 ${cards?.length ?? "…"} 枚`, `${cards?.length ?? "…"} unused`)
            : t(`全件 ${cards?.length ?? "…"} 枚`, `All ${cards?.length ?? "…"}`)}
        </span>
        <button type="button" className="primary" onClick={() => window.print()} disabled={!cards}>
          {t("印刷", "Print")}
        </button>
      </div>
      <p className="no-print small">
        {t(
          "名刺サイズ（91×55mm）のカードが、A4 縦 1 枚に 10 枚並びます。印刷の画面では、用紙を A4、倍率を 100%（「用紙に合わせる」などは使わない）、余白を「なし」か「デフォルト」にしてください。カードの左半分の画像は、設定の「QR コードのカード」で変えられます。",
          "Business-card-sized cards (91×55 mm), 10 per A4 portrait sheet. When printing, choose A4 paper, 100% scale (not “fit to page”), and “None” or “Default” margins. You can change the image on the left half under “QR code cards” in Settings.",
        )}
      </p>
      {error && <p className="error">{error}</p>}
      {imageError && (
        <p className="error no-print">
          {t(
            "カードの画像を読み込めませんでした。このまま印刷すると、QR コードだけのカードになります。",
            "The card image couldn’t be loaded. If you print now, cards will show only the QR code.",
          )}
        </p>
      )}
      <div className="qr-sheets">
        {sheets.map((sheet) => (
          <div key={sheet[0]!.token.token} className="qr-sheet">
            {sheet.map(({ token, src }) => (
              <div key={token.token} className={image ? "qr-card with-image" : "qr-card"}>
                {image && (
                  <div className="qr-card-image">
                    <img src={image} alt="" />
                  </div>
                )}
                <div className="qr-card-code">
                  <img className="qr" src={src} alt={t(`QR コード No. ${token.label}`, `QR code No. ${token.label}`)} />
                  <p className="qr-label">No. {token.label}</p>
                  <p className="qr-hint" lang="ja">
                    スマホのカメラで読み込んでください
                  </p>
                  <p className="qr-hint" lang="en">
                    Scan with your phone’s camera
                  </p>
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </main>
  );
}
