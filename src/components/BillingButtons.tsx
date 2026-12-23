"use client";

import { useState } from "react";
import { Button } from "./Button";

/** Asks our API for a Stripe page and goes there. */
export async function openStripe(path: string, body?: object): Promise<void> {
  const response = await fetch(path, {
    method: "POST",
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const data = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!response.ok || !data.url) {
    throw new Error(data.error ?? "Could not reach Stripe. Try again.");
  }
  // Stripe's hosted page: card details never touch our server (PAY-3).
  window.location.assign(data.url);
}

function StripeButton({
  path,
  label,
  busyLabel,
  variant,
}: {
  path: string;
  label: string;
  busyLabel: string;
  variant: "primary" | "secondary";
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function go() {
    setBusy(true);
    setError(null);
    try {
      await openStripe(path);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reach Stripe. Try again.");
      setBusy(false);
    }
  }

  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 6 }}>
      <Button type="button" variant={variant} onClick={go} disabled={busy}>
        {busy ? busyLabel : label}
      </Button>
      {error ? <span style={{ color: "var(--danger)", fontSize: 13 }}>{error}</span> : null}
    </span>
  );
}

/** Spec 006, PAY-4: opens the Stripe Customer Portal (card, invoices, cancel). */
export function PortalButton({ label = "Manage billing" }: { label?: string }) {
  return <StripeButton path="/api/v1/billing/portal" label={label} busyLabel="Opening Stripe…" variant="secondary" />;
}
