"use client";

import { useState } from "react";
import { THEMES, type ThemeId } from "@/lib/theme";
import { MockApp } from "./MockApp";
import styles from "./ThemePreview.module.css";

/** /theme-preview: the app's components in each theme, one at a time or side by side. */
export function ThemePreview({ current }: { current: ThemeId }) {
  const [theme, setTheme] = useState<ThemeId>(current);
  const [sideBySide, setSideBySide] = useState(false);
  const selected = THEMES.find((item) => item.id === theme)!;

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <p className="eyebrow">Prospect Ninja</p>
          <h1>Themes</h1>
          <p className={styles.lead}>
            The app is using <strong>{current}</strong>. To switch, set <code>APP_THEME</code> in{" "}
            <code>.env.local</code> (or in Vercel) and restart the dev server or redeploy.
          </p>
        </div>
        <div className={styles.controls} role="group" aria-label="Theme">
          {THEMES.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`${styles.chip} ${!sideBySide && item.id === theme ? styles.chipOn : ""}`}
              onClick={() => {
                setTheme(item.id);
                setSideBySide(false);
              }}
            >
              {item.name}
              {item.id === current ? <span className={styles.dot} title="In use" /> : null}
            </button>
          ))}
          <button
            type="button"
            className={`${styles.chip} ${sideBySide ? styles.chipOn : ""}`}
            onClick={() => setSideBySide((value) => !value)}
          >
            Side by side
          </button>
        </div>
      </header>

      {sideBySide ? (
        <div className={styles.grid}>
          {THEMES.map((item) => (
            <section key={item.id}>
              <div className={styles.caption}>
                <strong>{item.name}</strong> <code>APP_THEME={item.id}</code>
                <span>{item.description}</span>
              </div>
              <div className={styles.thumb} data-theme={item.id}>
                <MockApp />
              </div>
            </section>
          ))}
        </div>
      ) : (
        <section>
          <div className={styles.caption}>
            <strong>{selected.name}</strong> <code>APP_THEME={selected.id}</code>
            <span>{selected.description}</span>
          </div>
          <div className={styles.frame} data-theme={selected.id}>
            <MockApp />
          </div>
        </section>
      )}
    </div>
  );
}
