"use client";

import { useCallback, useEffect, useState } from "react";
import styles from "./BillingPanel.module.css";

type Status = { total: number; remaining: number; disabledReason: string | null };

const REFRESH_MS = 5_000;
/** Stop refreshing when the count hasn't moved for this long (the last threads may have failed). */
const STALLED_MS = 3 * 60_000;

const threads = (count: number) => `${count} thread${count === 1 ? "" : "s"}`;

/** Spec 012, CLS-8: tags all of a user's campaign threads with AI, on /admin/user/{id}. */
export function InboxTagsPanel({ userId }: { userId: string }) {
  const url = `/api/admin/users/${encodeURIComponent(userId)}/classify-inbox`;
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async (): Promise<Status | null> => {
    try {
      const response = await fetch(url);
      const data = (await response.json().catch(() => ({}))) as Status & { error?: string };
      if (!response.ok) {
        throw new Error(data.error ?? "Could not load the inbox counts.");
      }
      setStatus(data);
      return data;
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : "Request failed." });
      return null;
    }
  }, [url]);

  // Counting reads the user's whole message history, so only do it once the panel is opened.
  useEffect(() => {
    if (open) {
      void load();
    }
  }, [open, load]);

  useEffect(() => {
    if (!running) {
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    let lowest = Infinity;
    let movedAt = Date.now();
    const tick = async () => {
      const next = await load();
      if (stopped) {
        return;
      }
      if (next && next.remaining < lowest) {
        lowest = next.remaining;
        movedAt = Date.now();
      }
      if (next?.remaining === 0) {
        setRunning(false);
        setMessage({ ok: true, text: "Done. Every campaign thread is tagged." });
      } else if (Date.now() - movedAt > STALLED_MS) {
        setRunning(false);
        setMessage({ ok: false, text: "Some threads are not tagged yet. They may have failed; you can try again." });
      } else {
        timer = setTimeout(() => void tick(), REFRESH_MS);
      }
    };
    timer = setTimeout(() => void tick(), REFRESH_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [running, load]);

  async function start() {
    if (!status || !window.confirm(`Tag ${threads(status.remaining)} with AI? This makes ${status.remaining} AI calls.`)) {
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(url, { method: "POST" });
      const data = (await response.json().catch(() => ({}))) as { queued?: number; error?: string };
      if (!response.ok) {
        throw new Error(data.error ?? "Request failed.");
      }
      setMessage({
        ok: true,
        text: `Tagging ${threads(data.queued ?? 0)} in the background. It starts in about a minute, and you can leave this page.`,
      });
      setRunning(true);
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : "Request failed." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.panel}>
      <button type="button" className={styles.header} aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span>Inbox tags</span>
        <span aria-hidden>{open ? "▾" : "▸"}</span>
      </button>
      {open ? (
        <div className={styles.body}>
          <span className={styles.hint}>
            AI reads each conversation that belongs to a campaign and tags it Interested and Needs your reply. Threads
            that are up to date are skipped, and the user&apos;s own statuses don&apos;t change.
          </span>
          {status ? (
            <span>
              {threads(status.total)} with a campaign, <strong>{status.remaining}</strong> to tag.
            </span>
          ) : message ? null : (
            <span className={styles.hint}>Counting…</span>
          )}
          <div className={styles.row}>
            <button
              type="button"
              className={styles.button}
              disabled={busy || running || !status || status.disabledReason !== null}
              onClick={() => void start()}
            >
              {running ? "Tagging…" : "Tag all threads"}
            </button>
            {status?.disabledReason && !running ? <span className={styles.hint}>{status.disabledReason}</span> : null}
          </div>
          {message ? (
            <span role="status" className={message.ok ? styles.ok : styles.error}>
              {message.text}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
