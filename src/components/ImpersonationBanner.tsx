"use client";

import { useState } from "react";
import styles from "./ImpersonationBanner.module.css";

/** Spec 002 (IMP-3): shown on every app page while an admin impersonates a user. */
export function ImpersonationBanner({ name, email }: { name: string; email: string }) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function stop() {
    setStopping(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/impersonation", { method: "DELETE" });
      if (!response.ok) {
        throw new Error();
      }
      // /admin has its own root layout, so this is a full page load anyway.
      window.location.assign("/admin");
    } catch {
      setError("Could not stop. Try again, or log out.");
      setStopping(false);
    }
  }

  return (
    <div className={styles.banner} role="status">
      <span className={styles.text}>
        Viewing as <strong>{name || email}</strong>
        {name ? <span className={styles.email}> ({email})</span> : null}
      </span>
      {error ? <span className={styles.error}>{error}</span> : null}
      <button type="button" className={styles.stop} onClick={stop} disabled={stopping}>
        {stopping ? "Stopping…" : "Stop impersonating"}
      </button>
    </div>
  );
}
