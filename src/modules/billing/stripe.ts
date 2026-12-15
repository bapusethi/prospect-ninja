import { createHmac, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { resolveAuthUrl } from "@/lib/auth-env";
import { prisma } from "@/lib/db";
import { DAY_MS, paymentGraceDays, stripeConfig } from "./config";
import { sendBillingEmail } from "./emails";
import {
  contextFromEnv,
  effectiveFreePeriodEnd,
  getBillingInfo,
  graceEndsAt,
  loadUserBilling,
  upsertUserBilling,
  withBilling,
  type BillingRow,
} from "./state";

/**
 * Spec 006 — Stripe Checkout, Customer Portal and webhooks (PAY-3, PAY-4, PAY-9).
 * Talks to the Stripe REST API with fetch; card details only ever go to
 * Stripe's hosted pages. STRIPE_SECRET_KEY stays on the server (INV-8).
 */

const STRIPE_API = "https://api.stripe.com/v1";
/** Stripe Checkout refuses a trial_end less than 48 hours away. */
const CHECKOUT_MIN_TRIAL_MS = 48 * 60 * 60 * 1000;
/** Signatures older than this are refused (Stripe's default tolerance). */
const SIGNATURE_TOLERANCE_S = 300;

export class BillingApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "BillingApiError";
  }
}

export class StripeRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "StripeRequestError";
  }
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Swapped out by scripts/test-billing.ts so no request reaches Stripe. */
export const stripeTransport: { fetch: FetchLike } = {
  fetch: (url, init) => fetch(url, init),
};

type Params = Record<string, string | number | boolean | undefined>;

async function stripeRequest<T>(method: "GET" | "POST", path: string, params: Params = {}): Promise<T> {
  const { secretKey } = stripeConfig();
  if (!secretKey) {
    throw new StripeRequestError("STRIPE_SECRET_KEY is not set.", 500);
  }
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      body.set(key, String(value));
    }
  }
  const response = await stripeTransport.fetch(`${STRIPE_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: method === "POST" ? body.toString() : undefined,
  });
  const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!response.ok) {
    throw new StripeRequestError(data.error?.message ?? `Stripe returned ${response.status}.`, response.status);
  }
  return data as T;
}

function billingUrl(query = ""): string {
  return new URL(`/billing${query}`, resolveAuthUrl()).toString();
}

function unix(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

/**
 * PAY-3: a Checkout session (subscription mode) for the AUD $99/month price.
 * A `free` user gets a trial to the end of their free period, so adding a card
 * early never shortens it; anyone else is charged at once.
 */
export async function createCheckoutSession(userId: string, now = new Date()): Promise<{ url: string }> {
  const [info, user] = await Promise.all([getBillingInfo(userId, now), loadUserBilling(userId)]);
  if (!info || !user) {
    throw new BillingApiError("User not found.", 404);
  }
  if (info.state === "exempt") {
    throw new BillingApiError("Billing is not enabled.", 409, "billing_not_enabled");
  }
  if (info.state === "paid") {
    throw new BillingApiError("You already have a subscription.", 409, "already_subscribed");
  }
  const { priceId } = stripeConfig();
  const params: Params = {
    mode: "subscription",
    "line_items[0][price]": priceId,
    "line_items[0][quantity]": 1,
    client_reference_id: userId,
    "metadata[userId]": userId,
    "subscription_data[metadata][userId]": userId,
    success_url: billingUrl("?checkout=success"),
    cancel_url: billingUrl("?checkout=cancelled"),
  };
  if (user.stripeCustomerId) {
    params.customer = user.stripeCustomerId;
  } else {
    params.customer_email = user.email;
  }
  if (info.state === "free" && info.freePeriodEndsAt) {
    // Checkout needs trial_end ≥ 48h away. Closer than that, ask for 48h and
    // move it back to the real end when the session completes.
    const end = new Date(info.freePeriodEndsAt);
    const earliest = new Date(now.getTime() + CHECKOUT_MIN_TRIAL_MS + 60 * 60 * 1000);
    params["subscription_data[trial_end]"] = unix(end > earliest ? end : earliest);
  }
  const session = await stripeRequest<{ url: string }>("POST", "/checkout/sessions", params);
  return { url: session.url };
}

/** PAY-4: the Customer Portal (update card, invoices, cancel at period end). */
export async function createPortalSession(userId: string): Promise<{ url: string }> {
  const user = await loadUserBilling(userId);
  if (!user?.stripeCustomerId) {
    throw new BillingApiError("You don't have a billing account yet. Add a card first.", 409, "no_customer");
  }
  const session = await stripeRequest<{ url: string }>("POST", "/billing_portal/sessions", {
    customer: user.stripeCustomerId,
    return_url: billingUrl(),
  });
  return { url: session.url };
}

// ---------------------------------------------------------------------------
// Webhooks (PAY-9)

export type StripeEvent = {
  id: string;
  type: string;
  created: number;
  data: { object: Record<string, unknown> };
};

/**
 * Verifies the `Stripe-Signature` header (`t=…,v1=…`): HMAC-SHA256 of
 * `{t}.{raw body}` with STRIPE_WEBHOOK_SECRET, within 5 minutes.
 */
export function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string | undefined,
  now = new Date(),
): boolean {
  if (!header || !secret) {
    return false;
  }
  let timestamp: string | undefined;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [key, value] = part.split("=", 2);
    if (key === "t") {
      timestamp = value;
    } else if (key === "v1" && value) {
      signatures.push(value);
    }
  }
  const t = Number(timestamp);
  if (!timestamp || !Number.isFinite(t) || signatures.length === 0) {
    return false;
  }
  if (Math.abs(unix(now) - t) > SIGNATURE_TOLERANCE_S) {
    return false;
  }
  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest();
  return signatures.some((signature) => {
    const given = Buffer.from(signature, "hex");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** Builds a header that verifyStripeSignature accepts. For tests and local tools. */
export function signStripePayload(rawBody: string, secret: string, now = new Date()): string {
  const t = unix(now);
  const v1 = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

type StripeSubscription = {
  id: string;
  customer: string;
  status: string;
  cancel_at_period_end?: boolean;
  current_period_end?: number;
  items?: { data?: Array<{ current_period_end?: number }> };
};

type StripeInvoice = {
  id: string;
  customer: string;
  subscription?: string | null;
  parent?: { subscription_details?: { subscription?: string | null } | null } | null;
};

type StripeCheckoutSession = {
  id: string;
  mode?: string;
  client_reference_id?: string | null;
  customer?: string | null;
  subscription?: string | null;
};

const userSelect = { id: true, email: true, name: true, billing: true } as const;

type WebhookUser = { id: string; email: string; name: string } & BillingRow;

async function userById(userId: string): Promise<WebhookUser | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: userSelect });
  return user ? withBilling(user) : null;
}

function fromUnix(seconds: number | undefined | null): Date | null {
  return typeof seconds === "number" ? new Date(seconds * 1000) : null;
}

/** current_period_end moved onto subscription items in newer Stripe API versions. */
function periodEnd(subscription: StripeSubscription): Date | null {
  return fromUnix(subscription.current_period_end ?? subscription.items?.data?.[0]?.current_period_end);
}

function invoiceSubscriptionId(invoice: StripeInvoice): string | null {
  return invoice.subscription ?? invoice.parent?.subscription_details?.subscription ?? null;
}

/** Users are matched only by client_reference_id or the stored customer ID (PAY-9). */
async function userByCustomer(customerId: unknown): Promise<WebhookUser | null> {
  if (typeof customerId !== "string" || !customerId) {
    return null;
  }
  const row = await prisma.userBilling.findUnique({ where: { stripeCustomerId: customerId }, select: { userId: true } });
  return row ? userById(row.userId) : null;
}

/** The subscription columns to store for a Stripe subscription (PAY-9). */
function subscriptionUpdate(
  user: Pick<WebhookUser, "pastDueSince">,
  subscription: StripeSubscription,
  eventTime: Date,
): Partial<BillingRow> {
  const data: Partial<BillingRow> = {
    stripeSubscriptionId: subscription.id,
    subscriptionStatus: subscription.status,
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
    currentPeriodEnd: periodEnd(subscription),
  };
  if (subscription.status === "past_due") {
    if (!user.pastDueSince) {
      data.pastDueSince = eventTime;
    }
  } else if (subscription.status === "active" || subscription.status === "trialing" || subscription.status === "canceled") {
    data.pastDueSince = null;
  }
  return data;
}

const ENDED_STATUSES = ["canceled", "incomplete_expired"];

type Plan = {
  user: WebhookUser;
  update?: Partial<BillingRow>;
  /** Runs after the event is committed (emails, follow-up Stripe calls). */
  after?: () => Promise<void>;
};

async function planCheckoutCompleted(session: StripeCheckoutSession, now: Date): Promise<Plan | null> {
  if (session.mode && session.mode !== "subscription") {
    return null;
  }
  const userId = session.client_reference_id;
  if (!userId) {
    return null;
  }
  const user = await userById(userId);
  if (!user) {
    return null;
  }
  const update: Partial<BillingRow> = {};
  if (typeof session.customer === "string") {
    update.stripeCustomerId = session.customer;
  }
  let after: Plan["after"];
  if (typeof session.subscription === "string") {
    // customer.subscription.created can arrive first, before the customer is
    // linked; read the subscription now so the state is right either way.
    const subscription = await stripeRequest<StripeSubscription>(
      "GET",
      `/subscriptions/${encodeURIComponent(session.subscription)}`,
    );
    Object.assign(update, subscriptionUpdate(user, subscription, now));
    after = () => alignTrialEnd(user, subscription, now);
  }
  return { user, update, after };
}

/**
 * Checkout's trial is at least 48 hours. When the free period ends sooner, move
 * the first charge back to the real end (PAY-3: adding a card never shortens or
 * lengthens the free period).
 */
async function alignTrialEnd(user: WebhookUser, subscription: StripeSubscription, now: Date) {
  const end = effectiveFreePeriodEnd(user, contextFromEnv(now));
  if (subscription.status !== "trialing" || !end) {
    return;
  }
  const trialEnd = periodEnd(subscription);
  const wanted = end > now ? end : null;
  if (trialEnd && wanted && Math.abs(trialEnd.getTime() - wanted.getTime()) < 60 * 1000) {
    return;
  }
  await stripeRequest("POST", `/subscriptions/${encodeURIComponent(subscription.id)}`, {
    trial_end: wanted ? unix(wanted) : "now",
    proration_behavior: "none",
  });
}

async function planSubscriptionEvent(
  type: string,
  subscription: StripeSubscription,
  eventTime: Date,
): Promise<Plan | null> {
  const user = await userByCustomer(subscription.customer);
  if (!user) {
    return null;
  }
  // A late event for an older subscription must not overwrite the current one.
  // A new subscription replaces one that has ended.
  if (
    user.stripeSubscriptionId &&
    user.stripeSubscriptionId !== subscription.id &&
    !ENDED_STATUSES.includes(user.subscriptionStatus ?? "")
  ) {
    return { user };
  }
  if (type === "customer.subscription.deleted") {
    return {
      user,
      update: {
        stripeSubscriptionId: subscription.id,
        subscriptionStatus: "canceled",
        cancelAtPeriodEnd: false,
        pastDueSince: null,
      },
    };
  }
  return { user, update: subscriptionUpdate(user, subscription, eventTime) };
}

async function planInvoicePaid(invoice: StripeInvoice): Promise<Plan | null> {
  const user = await userByCustomer(invoice.customer);
  if (!user) {
    return null;
  }
  return { user, update: { pastDueSince: null } };
}

async function planInvoicePaymentFailed(invoice: StripeInvoice, eventTime: Date): Promise<Plan | null> {
  const user = await userByCustomer(invoice.customer);
  if (!user) {
    return null;
  }
  const subscriptionId = invoiceSubscriptionId(invoice);
  if (subscriptionId && user.stripeSubscriptionId && subscriptionId !== user.stripeSubscriptionId) {
    return { user };
  }
  // This is the first failed charge if none is recorded yet; the grace runs from it.
  const pastDueSince = user.pastDueSince ?? eventTime;
  return {
    user,
    update: user.pastDueSince ? undefined : { pastDueSince },
    after: () => sendPaymentFailedEmail(user, pastDueSince),
  };
}

/** One "payment failed" email per failed-payment episode, however often Stripe retries. */
async function sendPaymentFailedEmail(user: WebhookUser, pastDueSince: Date) {
  const graceEnd =
    graceEndsAt({ subscriptionStatus: "past_due", pastDueSince }) ??
    new Date(pastDueSince.getTime() + paymentGraceDays() * DAY_MS);
  await sendBillingEmail({
    user,
    type: "payment_failed_sent",
    key: `payment_failed:${user.id}:${pastDueSince.toISOString()}`,
    template: { kind: "payment_failed", graceEndsAt: graceEnd },
  });
}

export type WebhookResult = { applied: boolean; reason?: string };

/**
 * PAY-9: applies one verified Stripe event. Idempotent: the event ID is stored
 * as a BillingEvent in the same transaction as the change, so a repeat is a no-op.
 */
export async function handleStripeEvent(event: StripeEvent, now = new Date()): Promise<WebhookResult> {
  const seen = await prisma.billingEvent.findUnique({ where: { externalId: event.id }, select: { id: true } });
  if (seen) {
    return { applied: false, reason: "duplicate" };
  }
  const eventTime = fromUnix(event.created) ?? now;
  const object = event.data.object;
  let plan: Plan | null = null;
  switch (event.type) {
    case "checkout.session.completed":
      plan = await planCheckoutCompleted(object as unknown as StripeCheckoutSession, now);
      break;
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      plan = await planSubscriptionEvent(event.type, object as unknown as StripeSubscription, eventTime);
      break;
    case "invoice.paid":
      plan = await planInvoicePaid(object as unknown as StripeInvoice);
      break;
    case "invoice.payment_failed":
      plan = await planInvoicePaymentFailed(object as unknown as StripeInvoice, eventTime);
      break;
    default:
      return { applied: false, reason: "ignored" };
  }
  if (!plan) {
    return { applied: false, reason: "no_user" };
  }

  try {
    await prisma.$transaction(async (tx) => {
      await tx.billingEvent.create({
        data: {
          userId: plan.user.id,
          type: "stripe_event",
          externalId: event.id,
          data: { type: event.type },
        },
      });
      if (plan.update && Object.keys(plan.update).length > 0) {
        await upsertUserBilling(tx, plan.user.id, plan.update);
      }
    });
  } catch (error) {
    // Delivered twice at the same moment: the other delivery applied it.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { applied: false, reason: "duplicate" };
    }
    throw error;
  }

  if (plan.after) {
    try {
      await plan.after();
    } catch (error) {
      // The state change is committed; a failed follow-up must not make Stripe retry it.
      console.error(`[billing] follow-up for ${event.type} failed:`, error instanceof Error ? error.message : error);
    }
  }
  return { applied: true };
}
