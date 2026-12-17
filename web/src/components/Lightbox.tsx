import type { PhotoDto } from "@partally/shared";
import { formatDateTime } from "../format";
import { useNames, useT } from "../i18n";
import { Modal } from "./Modal";

/** 写真を全画面で表示する。背景・閉じるボタン・Esc で閉じる */
export function Lightbox(props: { photo: PhotoDto; onClose: () => void; children?: React.ReactNode }) {
  const { photo, onClose } = props;
  const t = useT();
  const tn = useNames();
  return (
    <Modal className="lightbox" label={t("写真", "Photo")} onClose={onClose}>
      <img src={photo.fullUrl} alt="" />
      <div className="lightbox-caption">
        <span>{photo.uploaderName && tn.name(photo.uploaderName)}</span>
        <span className="muted small">{formatDateTime(photo.createdAt)}</span>
        {props.children}
      </div>
      {/* 承認ボタンなどに最初からフォーカスが当たって誤操作しないよう、閉じるボタンにフォーカスする */}
      <button
        type="button"
        className="lightbox-close"
        onClick={onClose}
        aria-label={t("閉じる", "Close")}
        data-autofocus
      >
        ×
      </button>
    </Modal>
  );
}
