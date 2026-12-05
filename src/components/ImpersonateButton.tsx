"use client";

import { useState } from "react";
import styles from "./ImpersonateButton.module.css";

/** Spec 002 (IMP-6): on /admin/user/{id}, starts impersonating that user. */
export function ImpersonateButton({
  userId,
  email,
  disabledReason,
}: {
  userId: string;
  email: string;
  /** When set, the button is disabled and this note is shown instead. */
  disabledReason?: string | null;
}) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setStarting(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/impersonation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? "Could not start impersonating.");
      }
      // The app has its own root layout, so do a full page load.
      window.location.assign("/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start impersonating.");
      setStarting(false);
    }
  }

  return (
    <div className={styles.bar}>
      <button
        type="button"
        className={styles.button}
        onClick={start}
        disabled={starting || Boolean(disabledReason)}
      >
        {starting ? "Starting…" : "Impersonate"}
      </button>
      <span className={disabledReason || error ? styles.note : styles.hint}>
        {error ?? disabledReason ?? `See and use the app as ${email}.`}
      </span>
    </div>
  );
}
