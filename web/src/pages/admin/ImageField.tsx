import { GAME_CHOICE_IMAGE_MAX_EDGE, PRIZE_IMAGE_MAX_EDGE } from "@partally/shared";
import { useEffect, useId, useRef, useState } from "react";
import { useT } from "../../i18n";
import { processImage } from "../../photos/process";

/**
 * 編集中の画像。imageId は保存済みの画像、blob は新しく選んだ画像（縮小済み）。
 * url は表示用（保存済みなら署名付き URL、新しく選んだならその場で作った URL）。何も無ければ画像なし
 */
export interface ImageDraft {
  imageId?: string;
  blob?: Blob;
  url?: string;
}

/**
 * 種類ごとの見た目と縮小の大きさ。景品の画像は形がまちまちなので、枠に収めて全体を見せる。
 * ゲームの問題・選択肢の画像は四角く切り抜いて見せる（選択肢は小さく出し、縮小も小さめにする）。
 * QR コードのカードの画像（ロゴなど）は、景品と同じく全体を見せる
 */
const VARIANTS = {
  game: {
    field: "game-image-field",
    body: "game-image-field-body",
    preview: "game-image-preview",
    actions: "game-image-actions",
    placeholder: "🖼",
    remove: ["外す", "Remove"],
    maxEdge: PRIZE_IMAGE_MAX_EDGE,
  },
  choice: {
    field: "game-image-field small",
    body: "game-image-field-body",
    preview: "game-image-preview",
    actions: "game-image-actions",
    placeholder: "🖼",
    remove: ["外す", "Remove"],
    maxEdge: GAME_CHOICE_IMAGE_MAX_EDGE,
  },
  prize: {
    field: "",
    body: "prize-image-field",
    preview: "prize-image",
    actions: "prize-image-actions",
    placeholder: "🎁",
    remove: ["画像を外す", "Remove image"],
    maxEdge: PRIZE_IMAGE_MAX_EDGE,
  },
  qr: {
    field: "",
    body: "prize-image-field",
    preview: "prize-image",
    actions: "prize-image-actions",
    placeholder: "🖼",
    remove: ["画像を外す", "Remove image"],
    maxEdge: PRIZE_IMAGE_MAX_EDGE,
  },
} as const;

/** 画像として受け取るファイルか（HEIC は種類が空のことがあるので名前でも見る） */
function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || /\.hei[cf]$/i.test(file.name);
}

/** クリップボード・ドラッグの中の、最初の画像のファイル */
function imageFileOf(data: DataTransfer | null): File | undefined {
  if (!data) return undefined;
  return Array.from(data.files).find(isImageFile);
}

/** 貼り付けのキー（Mac・iPhone・iPad は ⌘） */
const PASTE_KEY = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘+V" : "Ctrl+V";

/**
 * 画像を選ぶ・変える・外す（景品・ゲーム・QR コードのカードで共通）。選んだ画像は端末で縮小・JPEG にしてから持つ
 * （アップロードは保存のとき。ImageUploads を使う）。
 * ファイルを選ぶほかに、欄にフォーカスして貼り付け（Ctrl+V）、「貼り付け」ボタン（クリップボードを読む）、
 * 画像ファイルのドラッグ＆ドロップでも入れられる（#330）。貼り付けは欄ごとに受けるので、ほかの欄には入らない
 */
export function ImageField(props: {
  label: string;
  image: ImageDraft;
  onChange: (image: ImageDraft) => void;
  /** 新しく作った表示用 URL（呼び出し側が閉じるときに解放する） */
  onPicked: (url: string) => void;
  /** 縮小を始めた（true）・終えた（false）。その間は保存させないときに使う（欄がいくつもある画面は、数を数える） */
  onProcessing?: (processing: boolean) => void;
  disabled?: boolean;
  variant?: keyof typeof VARIANTS;
}) {
  const { image } = props;
  const v = VARIANTS[props.variant ?? "game"];
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const labelId = useId();
  const t = useT();

  // 欄から外れた所（ダイアログの余白・ほかの入力欄）にファイルを落としても、ブラウザがそのファイルを開いて
  // 入力中のダイアログが消えないようにする（欄の上では、欄が先に受けて preventDefault する）
  useEffect(() => {
    const block = (e: DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);

  const busy = processing || props.disabled;

  async function pick(file: File | undefined) {
    if (!file) return;
    if (!isImageFile(file)) {
      setError(
        t("画像のファイルではありません。画像を選んでください。", "That isn’t an image file. Please choose an image."),
      );
      return;
    }
    setProcessing(true);
    props.onProcessing?.(true);
    setError(undefined);
    try {
      const blob = await processImage(file, v.maxEdge);
      const url = URL.createObjectURL(blob);
      props.onPicked(url);
      props.onChange({ blob, url });
    } catch {
      setError(
        t(
          "画像を読み込めませんでした。別の画像を選んでください。",
          "The image couldn’t be read. Please choose another.",
        ),
      );
    } finally {
      setProcessing(false);
      props.onProcessing?.(false);
    }
  }

  /** 「貼り付け」ボタン：クリップボードの画像を読む。読めないブラウザ・許可されないときは、キーでの貼り付けを案内する */
  async function pasteFromClipboard() {
    setError(undefined);
    const noImage = t(
      "クリップボードに画像がありません。画像をコピーしてから貼り付けてください。",
      "There’s no image on the clipboard. Copy an image first.",
    );
    const useKey = t(
      `クリップボードを読めませんでした。この欄を押してから ${PASTE_KEY} で貼り付けてください。`,
      `The clipboard couldn’t be read. Click this field and press ${PASTE_KEY} to paste.`,
    );
    if (!navigator.clipboard?.read) {
      setError(useKey);
      return;
    }
    let items: ClipboardItems;
    try {
      items = await navigator.clipboard.read();
    } catch {
      setError(useKey);
      return;
    }
    for (const item of items) {
      const type = item.types.find((type) => type.startsWith("image/"));
      if (!type) continue;
      const blob = await item.getType(type);
      await pick(new File([blob], `pasted.${type.split("/")[1] ?? "png"}`, { type }));
      return;
    }
    setError(noImage);
  }

  const classes = ["field", v.field, "image-drop-field", dragging ? "dragging" : ""].filter(Boolean).join(" ");
  return (
    // 欄を押す（フォーカスする）と貼り付け（Ctrl+V）を受け、ファイルを落とすと受け取る。
    // Tab では欄に止めない（tabIndex=-1。キーボードでは、欄の中のボタンにフォーカスして貼り付けられる）
    // biome-ignore lint/a11y/useSemanticElements: fieldset は枠・余白の見た目が変わるので、div に名前を付けて欄のまとまりにする
    <div
      className={classes}
      tabIndex={-1}
      role="group"
      aria-labelledby={labelId}
      onPaste={(e) => {
        if (busy) return;
        const file = imageFileOf(e.clipboardData);
        e.preventDefault();
        if (file) void pick(file);
        else
          setError(
            t(
              "クリップボードに画像がありません。画像をコピーしてから貼り付けてください。",
              "There’s no image on the clipboard. Copy an image first.",
            ),
          );
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        // ファイルを落としても、ブラウザがそのファイルを開かないようにする
        e.preventDefault();
        e.dataTransfer.dropEffect = busy ? "none" : "copy";
        if (!busy) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(false);
        if (busy) return;
        const files = Array.from(e.dataTransfer.files);
        if (files.length === 0) return;
        void pick(files.find(isImageFile) ?? files[0]);
      }}
    >
      <span id={labelId}>{props.label}</span>
      <div className={v.body}>
        {image.url ? (
          <img className={v.preview} src={image.url} alt={t("選んだ画像", "Chosen image")} />
        ) : (
          <span className={`${v.preview} placeholder`} aria-hidden="true">
            {v.placeholder}
          </span>
        )}
        <div className={v.actions}>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={busy}
            aria-label={
              image.url
                ? t(`${props.label}を変える`, `Change ${props.label}`)
                : t(`${props.label}を選ぶ`, `Choose ${props.label}`)
            }
          >
            {processing
              ? t("読み込み中…", "Loading…")
              : image.url
                ? t("画像を変える", "Change image")
                : t("画像を選ぶ", "Choose image")}
          </button>
          <button
            type="button"
            onClick={() => void pasteFromClipboard()}
            disabled={busy}
            aria-label={t(`${props.label}に貼り付け`, `Paste ${props.label}`)}
            title={t(
              `コピーした画像を入れます（この欄を押して ${PASTE_KEY} でも貼り付けられます）`,
              `Paste a copied image (you can also click this field and press ${PASTE_KEY})`,
            )}
          >
            {t("貼り付け", "Paste")}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*,.heic,.heif"
            hidden
            onChange={(e) => {
              void pick(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          {image.url && (
            <button
              type="button"
              className="link"
              onClick={() => props.onChange({})}
              disabled={props.disabled}
              aria-label={t(`${props.label}を外す`, `Remove ${props.label}`)}
            >
              {t(v.remove[0], v.remove[1])}
            </button>
          )}
        </div>
      </div>
      {props.variant !== "choice" && (
        <span className="muted small">
          {t(
            `コピーした画像は、この欄を押して ${PASTE_KEY} で貼り付けられます。画像ファイルをドラッグして落としても入れられます。`,
            `Click this field and press ${PASTE_KEY} to paste a copied image, or drag and drop an image file here.`,
          )}
        </span>
      )}
      {error && <span className="error small">{error}</span>}
    </div>
  );
}
