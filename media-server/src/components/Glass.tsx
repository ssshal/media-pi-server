import { useCallback, type HTMLAttributes, type ReactNode } from "react";
import clsx from "clsx";

/**
 * A glass surface. The specular sheen follows the pointer so the panel reads as
 * a physical, reflective object rather than a flat translucent rectangle.
 */
export default function Glass({
  children,
  className,
  sheen = true,
  rounded = "rounded-[20px]",
  ...rest
}: { children?: ReactNode; sheen?: boolean; rounded?: string } & HTMLAttributes<HTMLDivElement>) {
  const onMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty("--mx", `${e.clientX - rect.left}px`);
    e.currentTarget.style.setProperty("--my", `${e.clientY - rect.top}px`);
  }, []);

  return (
    <div {...rest} onMouseMove={onMove} className={clsx("glass", rounded, className)}>
      {sheen && <span className="glass-sheen" />}
      <div className="relative">{children}</div>
    </div>
  );
}
