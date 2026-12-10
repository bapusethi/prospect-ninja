"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/Button";

/** Window event fired after a delete, so quota displays can reload. */
export const PROSPECT_DELETED_EVENT = "prospect-deleted";

/** Discards a prospect. One discovered today gives its slot back to today's quota. */
export function ProspectDeleteButton({
  prospectId,
  redirectTo,
  label = "Delete",
}: {
  prospectId: string;
  /** Where to go after deleting; stays on the page (and refreshes) when omitted. */
  redirectTo?: string;
  label?: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onDelete() {
    if (
      !window.confirm(
        "Delete this prospect and its draft? They won't be discovered again. If they were discovered today, you get the slot back to discover someone else.",
      )
    ) {
      return;
    }
    setPending(true);
    setError(null);
    const response = await fetch(`/api/v1/prospects/${prospectId}`, { method: "DELETE" });
    const data = (await response.json()) as { error?: string };
    setPending(false);
    if (!response.ok) {
      setError(data.error ?? "Delete failed.");
      return;
    }
    window.dispatchEvent(new Event(PROSPECT_DELETED_EVENT));
    if (redirectTo) {
      router.push(redirectTo);
    }
    router.refresh();
  }

  return (
    <div>
      <Button type="button" variant="danger" disabled={pending} onClick={onDelete}>
        {pending ? "Deleting…" : label}
      </Button>
      {error ? (
        <p style={{ color: "var(--danger)", fontSize: 12, marginTop: 6 }}>{error}</p>
      ) : null}
    </div>
  );
}
