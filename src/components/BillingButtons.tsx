"use client";

import { useState } from "react";
import { Button } from "./Button";

async function openStripe(path: string): Promise<void> {
  const response = await fetch(path, { method: "POST" });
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

/** Spec 006, PAY-3: opens Stripe Checkout for the AUD $99/month plan. */
export function CheckoutButton({ label = "Add card — AUD $99/month" }: { label?: string }) {
  return <StripeButton path="/api/v1/billing/checkout" label={label} busyLabel="Opening Stripe…" variant="primary" />;
}

/** Spec 006, PAY-4: opens the Stripe Customer Portal (card, invoices, cancel). */
export function PortalButton({ label = "Manage billing" }: { label?: string }) {
  return <StripeButton path="/api/v1/billing/portal" label={label} busyLabel="Opening Stripe…" variant="secondary" />;
}
