"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { linkedinAccountLimits } from "@/config/linkedinAccounts";
import styles from "./BillingPanel.module.css";

/** Spec 011, FLA-1: whether the user has a paid LinkedIn account, on /admin/user/{id}. */
export function LinkedinTypePanel({ userId, premium: initial }: { userId: string; premium: boolean }) {
  const router = useRouter();
  const [premium, setPremium] = useState(initial);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const label = premium ? "Premium" : "Non-premium";

  async function change(next: boolean) {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/admin/users/${encodeURIComponent(userId)}/linkedin-type`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ premium: next }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        throw new Error(data.error ?? "Request failed.");
      }
      setPremium(next);
      setMessage({ ok: true, text: `Set to ${next ? "Premium" : "Non-premium"}. Applies to their next draft and send.` });
      // The user form below shows the same field.
      router.refresh();
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : "Request failed." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.panel}>
      <button type="button" className={styles.header} onClick={() => setOpen((value) => !value)}>
        <span>
          LinkedIn type <span className={styles.state}>{label}</span>
        </span>
        <span aria-hidden>{open ? "▾" : "▸"}</span>
      </button>
      {open ? (
        <div className={styles.body}>
          <span className={styles.hint}>
            Connection notes of up to {linkedinAccountLimits(true).noteMaxChars} characters for Premium (also Sales
            Navigator and Recruiter), {linkedinAccountLimits(false).noteMaxChars} for Non-premium. Drafts already written
            don&apos;t change.
          </span>
          <div className={styles.row}>
            {[true, false].map((value) => (
              <button
                key={String(value)}
                type="button"
                className={styles.button}
                disabled={busy || premium === value}
                onClick={() => void change(value)}
              >
                {value ? "Premium" : "Non-premium"}
              </button>
            ))}
          </div>
          {message ? <span className={message.ok ? styles.ok : styles.error}>{message.text}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
