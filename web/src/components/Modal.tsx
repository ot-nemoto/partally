import { type ReactNode, useEffect, useRef } from "react";

/**
 * ブラウザ標準の <dialog> によるモーダル。Esc での閉じる操作・開いたときのフォーカス移動・
 * 背面の操作不可はブラウザに任せる（日本語入力の変換中の Esc では閉じない）。
 * 背景（::backdrop、またはダイアログ自身の余白）を押しても閉じる。
 * 押し始めと離した場所がどちらも背景のときだけ閉じる（中で文字を選択して背景で離したときは閉じない）。
 */
export function Modal(props: {
  onClose: () => void;
  /** false の間は閉じられない（保存中など） */
  closable?: boolean;
  className?: string;
  label: string;
  children: ReactNode;
}) {
  const { onClose, closable = true } = props;
  const ref = useRef<HTMLDialogElement>(null);
  // 押し始めと離した場所が、どちらも背景だったか。click は押した要素と離した要素の両方を含む要素に届くので、
  // 中で押して背景で離しても（逆でも）<dialog> 自身に届く。押し始めと離した場所を見て、背景を押したときだけ閉じる
  const pressedOnBackdrop = useRef(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    // 開いたときのフォーカス先を指定したい場合は data-autofocus を付ける（無ければ最初の入力欄・ボタン）
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => dialog.close();
  }, []);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: 背景クリックに対応するキーボード操作は Esc（dialog の cancel イベント）で提供している
    <dialog
      ref={ref}
      className={props.className}
      aria-label={props.label}
      onCancel={(e) => {
        // Esc で閉じるかどうかはこちらで決め、表示状態は React 側で管理する。
        // ダイアログの中で開いたダイアログ（プレビューの中の詳細など）の Esc で、外側まで閉じないよう止める
        e.stopPropagation();
        // 閉じるのは <dialog> 自身の cancel（Esc）のときだけ。中のファイルの入力欄で選ぶ画面をキャンセルすると、
        // ブラウザがその欄に泡立つ cancel を送り、ここにも届くが、そのときは閉じない（#394）
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        if (closable) onClose();
      }}
      onPointerDown={(e) => {
        // 主ボタン（タッチ・ペンを含む）で押したときだけ数える。右クリックなどでは click が来ず、印が残るため
        pressedOnBackdrop.current = e.button === 0 && e.target === e.currentTarget;
      }}
      onPointerUp={(e) => {
        if (e.target !== e.currentTarget) pressedOnBackdrop.current = false;
      }}
      onPointerCancel={() => {
        pressedOnBackdrop.current = false;
      }}
      onClick={(e) => {
        const pressed = pressedOnBackdrop.current;
        pressedOnBackdrop.current = false;
        // ポインター操作を伴わない click（detail が 0。支援技術による仮想クリックなど）は、これまでどおり背景なら閉じる
        if (closable && (pressed || e.detail === 0) && e.target === e.currentTarget) onClose();
      }}
    >
      {props.children}
    </dialog>
  );
}
