"use client";

import type { ClientActionDialogContentProps } from "@premieroctet/next-admin";
import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * Spec 006, PAY-8: "Set free period end…" bulk action on /admin/user. Sets the
 * same end date for every selected user. A user's first end date starts
 * billing for them (PAY-2); a past date ends the free period now.
 */
export function BulkFreePeriodDialog({ resourceIds, onClose }: ClientActionDialogContentProps<"User">) {
  const router = useRouter();
  const [date, setDate] = useState(() => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const count = resourceIds?.length ?? 0;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // End of the chosen day, UTC.
      const until = new Date(`${date}T23:59:59.000Z`).toISOString();
      const response = await fetch("/api/admin/billing/bulk-free-period", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userIds: resourceIds, until, note: note.trim() || undefined }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        updated?: unknown[];
        failed?: Array<{ userId: string; error: string }>;
      };
      if (!response.ok) {
        throw new Error(data.error ?? "Could not update the free period.");
      }
      router.refresh();
      const failed = data.failed?.length ?? 0;
      onClose?.({
        type: failed > 0 ? "error" : "success",
        message:
          `Free period end set to ${date} for ${data.updated?.length ?? 0} user(s).` +
          (failed > 0 ? ` ${failed} failed: ${data.failed!.map((f) => f.error).join("; ")}` : ""),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update the free period.");
      setBusy(false);
    }
  }

  const label: React.CSSProperties = { display: "grid", gap: 4, fontSize: 14 };
  const input: React.CSSProperties = { border: "1px solid #cbd5e1", borderRadius: 6, padding: "6px 8px", font: "inherit" };

  return (
    <form onSubmit={submit} style={{ display: "grid", gap: 14, padding: 4 }}>
      <h2 style={{ fontSize: 18, fontWeight: 600 }}>Set free period end</h2>
      <p style={{ fontSize: 14, color: "#475569" }}>
        For {count} selected user{count === 1 ? "" : "s"}. Users who had no end date start being billed: they get an
        email with the date, a banner, and must choose a plan by then. A past date ends the free period now. Admins stay
        exempt.
      </p>
      <label style={label}>
        Ends on (end of day, UTC; up to a year ahead)
        <input style={input} type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
      </label>
      <label style={label}>
        Note (optional, saved with each change)
        <textarea style={{ ...input, minHeight: 60 }} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {error ? <p style={{ color: "#b91c1c", fontSize: 14 }}>{error}</p> : null}
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
        <button type="button" onClick={() => onClose?.()} disabled={busy} style={{ ...input, background: "#fff", cursor: "pointer" }}>
          Cancel
        </button>
        <button
          type="submit"
          disabled={busy || count === 0}
          style={{ ...input, background: "#6d28d9", borderColor: "#6d28d9", color: "#fff", fontWeight: 600, cursor: "pointer" }}
        >
          {busy ? "Saving…" : `Set for ${count} user${count === 1 ? "" : "s"}`}
        </button>
      </div>
    </form>
  );
}
