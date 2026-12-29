import styles from "./marketing.module.css";

/** The home page's drifting grid. Fixed behind everything and outside the layout: decoration only. */
export function Backdrop() {
  return (
    <div className={styles.backdrop} data-backdrop aria-hidden>
      <span />
    </div>
  );
}
