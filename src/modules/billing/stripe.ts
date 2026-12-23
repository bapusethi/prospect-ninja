import { createHmac, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { resolveAuthUrl } from "@/lib/auth-env";
import { prisma } from "@/lib/db";
import { DEFAULT_PLAN, type PlanId } from "@/config/plans";
import { DAY_MS, paymentGraceDays, planPriceId } from "./config";
import { sendBillingEmail } from "./emails";
import { lockPlan, planChangeData } from "./plans";
import { parseOfferedPlan, planForSubscriptionPrice, type SubscriptionPrice } from "./prices";
import {
  EMPTY_BILLING,
  contextFromEnv,
  getBillingInfo,
  getBillingState,
  graceEndsAt,
  loadUserBilling,
  upsertUserBilling,
  withBilling,
  type BillingRow,
} from "./state";
import { BillingApiError, stripeRequest, type StripeParams } from "./stripeClient";

export { BillingApiError, StripeRequestError, stripeTransport } from "./stripeClient";

/**
 * Specs 006 and 010 — Stripe Checkout, Customer Portal and webhooks (PAY-3,
 * PAY-4, PAY-9, PLN-3, PLN-5). Card details only ever go to Stripe's hosted pages.
 */

/** Stripe Checkout refuses a trial_end less than 48 hours away. */
const CHECKOUT_MIN_TRIAL_MS = 48 * 60 * 60 * 1000;
/** Signatures older than this are refused (Stripe's default tolerance). */
const SIGNATURE_TOLERANCE_S = 300;

function billingUrl(query = ""): string {
  return new URL(`/billing${query}`, resolveAuthUrl()).toString();
}

function unix(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

/**
 * PAY-3, PLN-5: a Checkout session (subscription mode) for the chosen plan's
 * price. It doesn't change the user's plan: the webhook does, once they pay.
 * A `free` user gets a trial to the end of their free period, so adding a card
 * early never shortens it; anyone else is charged at once.
 */
export async function createCheckoutSession(
  userId: string,
  requestedPlan: unknown,
  now = new Date(),
): Promise<{ url: string }> {
  const plan = parseOfferedPlan(requestedPlan);
  const [info, user] = await Promise.all([getBillingInfo(userId, now), loadUserBilling(userId)]);
  if (!info || !user) {
    throw new BillingApiError("User not found.", 404);
  }
  if (info.state === "exempt") {
    throw new BillingApiError("Billing is not enabled for your account.", 409, "billing_not_enabled");
  }
  if (info.state === "paid") {
    throw new BillingApiError("You already have a subscription.", 409, "already_subscribed");
  }
  const params: StripeParams = {
    mode: "subscription",
    "line_items[0][price]": planPriceId(plan),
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
  items?: { data?: Array<{ current_period_end?: number; price?: SubscriptionPrice }> };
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

/** Statuses of a subscription the user has actually started (not an unpaid first invoice). */
const STARTED_STATUSES = ["trialing", "active", "past_due"];

/** PLN-3: the plan a started subscription is for, or null to leave the user's plan alone. */
async function subscribedPlan(subscription: StripeSubscription): Promise<PlanId | null> {
  if (!STARTED_STATUSES.includes(subscription.status)) {
    return null;
  }
  return planForSubscriptionPrice(subscription.id, subscription.items?.data?.[0]?.price);
}

function readSubscription(id: string): Promise<StripeSubscription> {
  return stripeRequest<StripeSubscription>("GET", `/subscriptions/${encodeURIComponent(id)}`);
}

/** What to do for one event. */
type EventPlan = {
  user: WebhookUser;
  update?: Partial<BillingRow>;
  /** The payment plan (Starter, Growth) of the user's subscription (PLN-3). */
  subscribedPlan?: PlanId | null;
  /** Runs after the event is committed (emails, follow-up Stripe calls). */
  after?: () => Promise<void>;
};

async function planCheckoutCompleted(session: StripeCheckoutSession, now: Date): Promise<EventPlan | null> {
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
  let after: EventPlan["after"];
  let paidPlan: PlanId | null = null;
  if (typeof session.subscription === "string") {
    // customer.subscription.created can arrive first, before the customer is
    // linked; read the subscription now so the state is right either way.
    const subscription = await readSubscription(session.subscription);
    Object.assign(update, subscriptionUpdate(user, subscription, now));
    paidPlan = await subscribedPlan(subscription);
    after = () => alignTrialEnd(user, subscription, now);
  }
  return { user, update, subscribedPlan: paidPlan, after };
}

/**
 * Checkout's trial is at least 48 hours. When the free period ends sooner, move
 * the first charge back to the real end (PAY-3: adding a card never shortens or
 * lengthens the free period).
 */
async function alignTrialEnd(user: WebhookUser, subscription: StripeSubscription, now: Date) {
  const end = user.freePeriodEndsAt;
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
): Promise<EventPlan | null> {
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
  // Events can arrive late or out of order: use what Stripe has now (PLN-3).
  const current = await readSubscription(subscription.id);
  return {
    user,
    update: subscriptionUpdate(user, current, eventTime),
    subscribedPlan: await subscribedPlan(current),
  };
}

async function planInvoicePaid(invoice: StripeInvoice): Promise<EventPlan | null> {
  const user = await userByCustomer(invoice.customer);
  if (!user) {
    return null;
  }
  return { user, update: { pastDueSince: null } };
}

async function planInvoicePaymentFailed(invoice: StripeInvoice, eventTime: Date): Promise<EventPlan | null> {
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

/**
 * PLN-3, PLN-5: the plan columns to write for a subscription to `plan`. The new
 * limits start at the next 00:00 UTC, or at once when this payment ends a hold.
 * Never touches planOverride.
 */
async function applySubscribedPlan(
  tx: Prisma.TransactionClient,
  user: Pick<WebhookUser, "id" | "email">,
  update: Partial<BillingRow>,
  plan: PlanId,
  now: Date,
): Promise<Partial<BillingRow>> {
  await lockPlan(tx, user.id);
  const current = (await tx.userBilling.findUnique({ where: { userId: user.id } })) ?? EMPTY_BILLING;
  const ctx = contextFromEnv();
  const endsHold =
    getBillingState({ ...current, email: user.email }, now, ctx) === "on_hold" &&
    getBillingState({ ...current, ...update, email: user.email }, now, ctx) === "paid";
  if ((current.plan ?? DEFAULT_PLAN) !== plan) {
    await tx.billingEvent.create({
      data: {
        userId: user.id,
        type: "plan_changed",
        data: { oldPlan: current.plan ?? DEFAULT_PLAN, newPlan: plan, source: "stripe" },
      },
    });
  }
  return {
    ...planChangeData(current, { plan }, now),
    ...(endsHold ? { previousPlan: null, planChangedAt: null } : {}),
  };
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
  let plan: EventPlan | null = null;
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
      const update = { ...plan.update };
      if (plan.subscribedPlan) {
        Object.assign(update, await applySubscribedPlan(tx, plan.user, update, plan.subscribedPlan, now));
      }
      if (Object.keys(update).length > 0) {
        await upsertUserBilling(tx, plan.user.id, update);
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
