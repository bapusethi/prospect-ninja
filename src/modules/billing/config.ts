/**
 * Spec 006 configuration. Read from process.env on every call (not cached at
 * import) so tests and scripts can switch enforcement on and off. Stripe
 * secrets are read only on the server (INV-8).
 */

function optional(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function positiveInt(name: string, fallback: number): number {
  const parsed = Number(optional(name));
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export const DAY_MS = 24 * 60 * 60 * 1000;

/** The single plan (spec 006, Q1): AUD $99 per month, in cents. */
export const PRICE = { amount: 9900, currency: "aud", interval: "month" } as const;
export const PRICE_LABEL = "AUD $99/month";

/** Longest an admin may set a free period, from now (PAY-8). */
export const MAX_FREE_PERIOD_DAYS = 365;
/** Banner turns to the warning colour, and the reminder is sent, from this many days left. */
export const REMINDER_DAYS = 2;
/** The grace-ending email goes out this many days before the grace ends (PAY-10). */
export const GRACE_WARNING_DAYS = 7;

export function freePeriodDays(): number {
  return positiveInt("FREE_PERIOD_DAYS", 7);
}

export function paymentGraceDays(): number {
  return positiveInt("PAYMENT_GRACE_DAYS", 30);
}

export function stripeConfig() {
  return {
    secretKey: optional("STRIPE_SECRET_KEY"),
    webhookSecret: optional("STRIPE_WEBHOOK_SECRET"),
    priceId: optional("STRIPE_PRICE_ID"),
  };
}

export function isStripeConfigured(): boolean {
  const { secretKey, webhookSecret, priceId } = stripeConfig();
  return Boolean(secretKey && webhookSecret && priceId);
}

/**
 * BILLING_ENFORCED_FROM: the launch time (ISO 8601, e.g. 2027-01-05T00:00:00Z).
 * Users without their own free period end get launch + FREE_PERIOD_DAYS (PAY-2).
 * Never change it after launch: it moves those users' end dates.
 */
export function billingEnforcedFrom(): Date | null {
  const value = optional("BILLING_ENFORCED_FROM");
  if (!value) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** True once BILLING_ENFORCED_FROM is set and has passed: billing has launched. */
export function hasBillingLaunched(now = new Date()): boolean {
  const from = billingEnforcedFrom();
  return Boolean(from && now >= from);
}

/**
 * PAY-11: enforced only with BILLING_ENFORCED=true, Stripe fully configured,
 * and the launch time (BILLING_ENFORCED_FROM) reached. BILLING_ENFORCED is the
 * kill switch; turning it off and on again keeps everyone's dates.
 */
export function isBillingEnforced(now = new Date()): boolean {
  return (
    optional("BILLING_ENFORCED")?.toLowerCase() === "true" && isStripeConfigured() && hasBillingLaunched(now)
  );
}
