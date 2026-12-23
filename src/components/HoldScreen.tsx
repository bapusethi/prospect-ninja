import Link from "next/link";
import type { BillingInfo } from "@/modules/billing/state";
import { getPlanOptions } from "@/modules/billing/prices";
import { Card } from "./Card";
import { PlanForm } from "./PlanForm";

/**
 * Specs 006 (PAY-5) and 010 (PLN-5): replaces every app page except /billing and /settings while
 * the effective user is on hold. The navigation stays around it.
 */
export async function HoldScreen({ billing }: { billing: Pick<BillingInfo, "hadSubscription" | "ownPlan"> }) {
  const plans = await getPlanOptions();
  return (
    <Card>
      <div style={{ maxWidth: 640, margin: "24px auto", textAlign: "center", display: "grid", gap: 14 }}>
        <h1 style={{ fontSize: 24 }}>
          {billing.hadSubscription ? "Your subscription has ended" : "Your free period has ended"}
        </h1>
        <p style={{ color: "var(--text-secondary)" }}>
          Your campaigns are paused and your data is safe. Choose a plan to continue where you left off.
        </p>
        <PlanForm
          plans={plans}
          ownPlan={billing.ownPlan}
          hadSubscription={billing.hadSubscription}
          state="on_hold"
          firstChargeOn={null}
        />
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
