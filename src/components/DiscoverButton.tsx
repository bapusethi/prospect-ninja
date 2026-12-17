"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/Button";

/** `children` (e.g. a status badge) sits beside the button, above any message. */
export function DiscoverButton({
  campaignId,
  children,
}: {
  campaignId: string;
  children?: ReactNode;
}) {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function discover() {
    setPending(true);
    setMessage(null);
    const response = await fetch(`/api/v1/campaigns/${campaignId}/discover`, {
      method: "POST",
    });
    const data = (await response.json()) as {
      error?: string;
      result?: {
        queued?: boolean;
        added: number;
        skippedDuplicates: number;
        demo?: boolean;
        draftsQueued?: boolean;
        evaluated?: number;
        belowThreshold?: number;
        backlogUsed?: number;
        minMatchScore?: number;
        quotaReached?: boolean;
      };
    };
    setPending(false);
    if (!response.ok) {
      setMessage(data.error ?? "Discovery failed.");
      return;
    }
    const result = data.result;
    if (result?.queued) {
      setMessage("We're discovering prospects for this campaign. Please check back later.");
      router.refresh();
      return;
    }
    if (result?.quotaReached) {
      setMessage("Today's prospect limit for this campaign is already reached.");
      router.refresh();
      return;
    }
    const extra = result?.demo
      ? " Demo data — connect LinkedIn in Settings to search real people."
      : "";
    const scoring =
      result?.evaluated || result?.backlogUsed
        ? ` AI scored ${result.evaluated ?? 0} new ${result.evaluated === 1 ? "person" : "people"}; ${result.belowThreshold ?? 0} scored below ${result.minMatchScore ?? 50}.${result.backlogUsed ? ` ${result.backlogUsed} came from earlier qualified matches.` : ""}`
        : "";
    const drafts = data.result?.draftsQueued
      ? " Drafting messages in the background — refresh in a moment."
      : "";
    setMessage(
      `Added ${result?.added ?? 0} prospects (${result?.skippedDuplicates ?? 0} duplicates skipped).${scoring}${drafts}${extra}`,
    );
    router.refresh();
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        {children}
        <Button type="button" onClick={discover} disabled={pending}>
          {pending ? "Discovering…" : "Discover now"}
        </Button>
      </div>
      {message ? (
        <p
          role="status"
          style={{
            marginTop: 8,
            maxWidth: 280,
            color: "var(--muted)",
            fontSize: 13,
            lineHeight: 1.4,
            textAlign: "right",
          }}
        >
          {message}
        </p>
      ) : null}
    </div>
  );
}
