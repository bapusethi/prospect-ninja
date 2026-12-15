import Link from "next/link";
import type { BillingInfo } from "@/modules/billing/state";
import { CheckoutButton } from "./BillingButtons";
import { Card } from "./Card";

/**
 * Spec 006, PAY-5: replaces every app page except /billing and /settings while
 * the effective user is on hold. The navigation stays around it.
 */
export function HoldScreen({ billing }: { billing: Pick<BillingInfo, "hadSubscription"> }) {
  return (
    <Card>
      <div style={{ maxWidth: 560, margin: "24px auto", textAlign: "center", display: "grid", gap: 14 }}>
        <h1 style={{ fontSize: 24 }}>
          {billing.hadSubscription ? "Your subscription has ended" : "Your free period has ended"}
        </h1>
        <p style={{ color: "var(--text-secondary)" }}>
          Your campaigns are paused and your data is safe. Add a card to continue where you left off.
        </p>
        <div>
          <CheckoutButton />
        </div>
        <p style={{ color: "var(--muted)", fontSize: 14 }}>
          <Link href="/billing">Billing</Link> · <Link href="/settings">Settings</Link>
        </p>
        <form action="/api/auth/logout" method="post">
          <button
            type="submit"
            style={{ background: "none", border: "none", color: "var(--muted)", textDecoration: "underline", cursor: "pointer" }}
          >
            Sign out
          </button>
        </form>
      </div>
    </Card>
  );
}
