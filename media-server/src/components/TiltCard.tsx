import { useCallback, useRef, type ReactNode } from "react";
import clsx from "clsx";

const MAX_TILT = 8; // degrees — enough to feel dimensional, never gimmicky

/**
 * CSS-3D tilt. This is Tier 1 of the 3D strategy: real perspective on every
 * card at effectively zero cost, no WebGL required, and it degrades instantly
 * on touch devices because there is no hover to trigger it.
 */
export default function TiltCard({
  children,
  className,
  disabled = false
}: { children: ReactNode; className?: string; disabled?: boolean }) {
  const cardRef = useRef<HTMLDivElement>(null);

  const onMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const card = cardRef.current;
    if (!card || disabled) return;
    const rect = card.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width;
    const py = (e.clientY - rect.top) / rect.height;

    card.style.transform =
      `rotateY(${(px - 0.5) * MAX_TILT * 2}deg) rotateX(${(0.5 - py) * MAX_TILT * 2}deg) translateZ(6px)`;
    card.style.setProperty("--gx", `${px * 100}%`);
    card.style.setProperty("--gy", `${py * 100}%`);
  }, [disabled]);

  const reset = useCallback(() => {
    const card = cardRef.current;
    if (card) card.style.transform = "rotateY(0deg) rotateX(0deg) translateZ(0)";
  }, []);

  return (
    <div className={clsx("tilt-scene", className)} onMouseMove={onMove} onMouseLeave={reset}>
      <div ref={cardRef} className="tilt-card relative h-full w-full">
        {children}
        <span className="tilt-gloss" />
      </div>
    </div>
  );
}
