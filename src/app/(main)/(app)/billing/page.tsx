import type { Metadata } from "next";
import { Banner } from "@/components/Banner";
import { CheckoutButton, PortalButton } from "@/components/BillingButtons";
import { Card } from "@/components/Card";
import { PageHeader } from "@/components/PageHeader";
import { getRequestBilling, requireUser } from "@/lib/session";
import { PRICE_LABEL } from "@/modules/billing/config";
import type { BillingInfo } from "@/modules/billing/state";

export const metadata: Metadata = { title: "Billing" };

function formatDay(iso: string | null): string {
  return iso ? new Intl.DateTimeFormat("en-AU", { dateStyle: "long", timeZone: "UTC" }).format(new Date(iso)) : "—";
}

function summary(billing: BillingInfo): string {
  switch (billing.state) {
    case "free":
      return billing.freePeriodEndsAt
        ? `You're in your free period: ${billing.daysLeft} ${billing.daysLeft === 1 ? "day" : "days"} left (ends ${formatDay(billing.freePeriodEndsAt)}). Add a card any time; you won't be charged until it ends.`
        : "You're in your free period.";
    case "paid":
      if (billing.subscriptionStatus === "trialing") {
        return billing.cancelAtPeriodEnd
          ? `Your subscription is cancelled and ends with your free period on ${formatDay(billing.currentPeriodEnd ?? billing.freePeriodEndsAt)}. You won't be charged.`
          : `Your card is on file. Your first charge of ${PRICE_LABEL.replace("/month", "")} is on ${formatDay(billing.currentPeriodEnd ?? billing.freePeriodEndsAt)}, when your free period ends.`;
      }
      if (billing.subscriptionStatus === "past_due") {
        return `We couldn't charge your card. Update it by ${formatDay(billing.graceEndsAt)} to keep your account active.`;
      }
      return billing.cancelAtPeriodEnd
        ? `Your subscription is cancelled. You keep full access until ${formatDay(billing.currentPeriodEnd)}.`
        : `Your subscription is active. Next charge: ${formatDay(billing.currentPeriodEnd)}.`;
    case "on_hold":
      return billing.hadSubscription
        ? "Your subscription has ended. Your campaigns are paused and your data is safe."
        : "Your free period has ended. Your campaigns are paused and your data is safe.";
    default:
      return "";
  }
}

/** Spec 006 (PAY-3, PAY-4): open on hold, like /settings. */
export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<{ checkout?: string }>;
}) {
  await requireUser({ allowOnHold: true });
  const billing = await getRequestBilling();
  const { checkout } = await searchParams;

  if (!billing || billing.state === "exempt") {
    return (
      <>
        <PageHeader kicker="Workspace" title="Billing" description="Plan and payment." />
        <Card>
          <p>Billing is not enabled{billing ? " for your account" : ""}. Everything in the app is available.</p>
        </Card>
      </>
    );
  }

  const canSubscribe = billing.state !== "paid";
  return (
    <>
      <PageHeader
        kicker="Workspace"
        title="Billing"
        description={`One plan: ${PRICE_LABEL}. Cards are handled by Stripe and never reach our servers.`}
      />
      {checkout === "success" ? (
        <Banner tone="info">
          Thanks! Stripe has your card. It can take a few seconds to show here; refresh if it still says otherwise.
        </Banner>
      ) : null}
      {checkout === "cancelled" ? <Banner tone="warn">Checkout was cancelled. Nothing has changed.</Banner> : null}
      <Card>
        {billing.state === "on_hold" ? (
          <h2 style={{ marginBottom: 8 }}>
            {billing.hadSubscription ? "Your subscription has ended" : "Your free period has ended"}
          </h2>
        ) : null}
        <p style={{ marginBottom: 16 }}>{summary(billing)}</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
          {canSubscribe ? <CheckoutButton /> : null}
          {billing.hasCustomer ? <PortalButton label={canSubscribe ? "Invoices" : "Manage billing"} /> : null}
        </div>
        {billing.state === "paid" ? (
          <p style={{ color: "var(--muted)", fontSize: 13, marginTop: 12 }}>
            Update your card, see invoices or cancel in Manage billing. Cancelling takes effect at the end of the period
            you&apos;ve paid for.
          </p>
        ) : null}
      </Card>
    </>
  );
}
