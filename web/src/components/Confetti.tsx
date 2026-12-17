import { useEffect, useRef } from "react";

/** 紙吹雪の枚数・飛ぶ時間（ミリ秒） */
const PIECES = 160;
const DURATION_MS = 3_200;
/** 紙の色（ランキングの色に合わせる） */
const COLORS = ["--gold", "--accent", "--series-2", "--series-3", "--series-4", "--series-5"];

interface Piece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  angle: number;
  spin: number;
  color: string;
}

/**
 * クラッカーの紙吹雪（#460）。画面の左右の下から紙を打ち上げ、重力で落としながら回して消す。
 * 置いた所の大きさの canvas に描き、押した操作は下へ通す。音は出さない。
 * 視差効果を減らす設定の端末では何も描かない（呼ぶ側でも出さない）
 */
export function Confetti() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    ctx.scale(ratio, ratio);
    const style = getComputedStyle(canvas);
    const colors = COLORS.map((name) => style.getPropertyValue(name).trim() || "#f5b301");
    // 左右の下の角から、内側の上へ向けて打ち上げる
    const pieces: Piece[] = Array.from({ length: PIECES }, (_, i) => {
      const left = i % 2 === 0;
      const angle = ((left ? -60 : -120) + (Math.random() - 0.5) * 40) * (Math.PI / 180);
      // 画面の高さの 3〜8 割ほどまで上がって落ちる速さ
      const speed = (0.6 + Math.random() * 0.4) * Math.sqrt(Math.max(height, 480) * 0.0032 * 0.8);
      return {
        x: left ? 0 : width,
        y: height,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: 7 + Math.random() * 6,
        angle: Math.random() * Math.PI,
        spin: (Math.random() - 0.5) * 0.3,
        color: colors[i % colors.length] ?? "#f5b301",
      };
    });
    let frame = 0;
    let last = performance.now();
    const begin = last;
    const draw = (now: number) => {
      // 画面が隠れていた後などで、1 コマで大きく飛ばないよう、進める時間を抑える
      const dt = Math.min(now - last, 40);
      last = now;
      const elapsed = now - begin;
      ctx.clearRect(0, 0, width, height);
      ctx.globalAlpha = Math.max(0, Math.min(1, (DURATION_MS - elapsed) / 600));
      for (const p of pieces) {
        p.vy += 0.0016 * dt;
        p.vx *= 0.995;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.angle += p.spin;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.angle);
        ctx.fillStyle = p.color;
        // 回っているように見せるため、横幅を角度で伸び縮みさせる
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size * Math.abs(Math.cos(p.angle * 2)) + 1, p.size / 2);
        ctx.restore();
      }
      if (elapsed < DURATION_MS) frame = requestAnimationFrame(draw);
      else ctx.clearRect(0, 0, width, height);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);
  // 飾りなので、読み上げでは無いものとして扱う
  return (
    <div className="confetti" aria-hidden="true">
      <canvas ref={ref} />
    </div>
  );
}
