import type { ReactNode } from "react";
import styles from "./marketing.module.css";

/** Words underlined by hand: the site's recurring mark. */
export function PenLine({ children }: { children: ReactNode }) {
  return (
    <span className={styles.pen}>
      {children}
      <svg viewBox="0 0 200 18" preserveAspectRatio="none" fill="none" aria-hidden>
        <path pathLength={1} d="M3 11C38 5 78 4 112 6c30 1 58 2 85-1-32 3-70 5-104 10" />
      </svg>
    </span>
  );
}
