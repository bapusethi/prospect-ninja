"use client";

import { useEffect, useRef, type ReactNode } from "react";
import styles from "./marketing.module.css";

/**
 * Plays a short upward slide the first time its content enters the screen. The
 * resting state is always the final one, fully visible: if the animation never
 * runs (no JavaScript, reduced motion, a fast scroll), nothing is missing.
 */
export function Reveal({
  as: Tag = "div",
  className = "",
  delay = 0,
  children,
}: {
  as?: "div" | "li";
  className?: string;
  /** Milliseconds, to stagger items in a row. */
  delay?: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (
      !element ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      element.getBoundingClientRect().top < window.innerHeight
    ) {
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        element.dataset.reveal = "shown";
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <Tag
      ref={ref as React.RefObject<never>}
      className={`${styles.reveal} ${className}`}
      style={delay ? { animationDelay: `${delay}ms` } : undefined}
    >
      {children}
    </Tag>
  );
}
