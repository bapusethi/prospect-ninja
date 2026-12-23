import { PLAN_IDS, type PlanId } from "@/config/plans";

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
    priceId: optional("STRIPE_PRICE_ID"), // Starter
    growthPriceId: optional("STRIPE_PRICE_ID_GROWTH"),
  };
}

/** The Stripe price a plan is sold at (spec 010), or undefined when it isn't on sale. */
export function planPriceId(plan: PlanId): string | undefined {
  const { priceId, growthPriceId } = stripeConfig();
  return { starter: priceId, growth: growthPriceId }[plan];
}

/** Plans with a Stripe price: the ones users can try and buy. */
export function offeredPlans(): PlanId[] {
  return PLAN_IDS.filter((plan) => planPriceId(plan));
}

export function isStripeConfigured(): boolean {
  const { secretKey, webhookSecret, priceId } = stripeConfig();
  return Boolean(secretKey && webhookSecret && priceId);
}

/**
 * PAY-11: billing works only with Stripe fully configured. Without it every
 * user is exempt (demo mode, NFR-5), so nobody can be held with no way to pay.
 * Removing the Stripe keys is the global off switch.
 */
export function isBillingActive(): boolean {
  return isStripeConfigured();
}

/**
 * PAY-1: BILLING_ENFORCED=true gives each new sign-up a free period end
 * (sign-up + FREE_PERIOD_DAYS). That is all it does: whether a user is billed
 * depends only on whether they have an end date.
 */
export function newUsersGetFreePeriod(): boolean {
  return optional("BILLING_ENFORCED")?.toLowerCase() === "true";
}

/** PLN-4: sign-ups pick a plan to try only when they get a free period that is billed after. */
export function signUpPlans(): PlanId[] {
  return newUsersGetFreePeriod() && isBillingActive() ? offeredPlans() : [];
}
