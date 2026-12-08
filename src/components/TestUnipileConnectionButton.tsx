"use client";

import { useState } from "react";
import type { UnipileTestResult } from "@/modules/integrations/unipileTest";
import styles from "./ImpersonateButton.module.css";

/** On /admin/integrationConnection/{id} for Unipile rows: runs a read-only live check. */
export function TestUnipileConnectionButton({ connectionId }: { connectionId: string }) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<UnipileTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setTesting(true);
    setError(null);
    setResult(null);
    try {
      const response = await fetch("/api/admin/integrations/unipile/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId }),
      });
      const data = (await response.json().catch(() => ({}))) as UnipileTestResult & {
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.error ?? "Could not run the test.");
      }
      setResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not run the test.");
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className={styles.bar} style={{ flexDirection: "column", alignItems: "stretch" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <button type="button" className={styles.button} onClick={run} disabled={testing}>
          {testing ? "Testing…" : "Test connection"}
        </button>
        <span className={error || (result && !result.ok) ? styles.note : styles.hint}>
          {error ??
            (result
              ? result.ok
                ? "LinkedIn connection works."
                : "LinkedIn connection has a problem."
              : "Read-only check against Unipile.")}
        </span>
      </div>
      {result ? (
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {result.steps.map((step) => (
            <li key={step.name} className={step.ok ? styles.hint : styles.note}>
              {step.ok ? "✓" : "✗"} <strong>{step.name}</strong>: {step.detail}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
