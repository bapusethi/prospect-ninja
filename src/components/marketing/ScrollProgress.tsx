"use client";

import { type ReactNode, useEffect, useRef } from "react";

/**
 * Sets `--progress` (0 to 1) on its element as it scrolls through the screen.
 * CSS falls back to 1, so without JavaScript or with reduced motion the line is
 * simply complete.
 */
export function ScrollProgress({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    let frame = 0;
    const update = () => {
      frame = 0;
      const { top, height } = element.getBoundingClientRect();
      const progress = (window.innerHeight * 0.75 - top) / (height * 0.85);
      element.style.setProperty("--progress", Math.min(1, Math.max(0, progress)).toFixed(3));
    };
    const schedule = () => {
      frame ||= requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, []);

  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
