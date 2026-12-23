/**
 * Spec 006 — payment firewall (PAY-1 … PAY-11), against the database in
 * .env.local. Stripe and Unipile are mocked; emails go to the console (SMTP
 * off). Only users this script creates are touched.
 * Run with: npm run test:billing
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { prisma } from "../src/lib/db";
import { env } from "../src/lib/env";
import { fromUnknownError } from "../src/lib/http";
import { prepareCampaignDiscovery } from "../src/inngest/functions/discover";
import { runProspectDraft } from "../src/inngest/functions/generateDrafts";
import { registerUser } from "../src/modules/auth/register";
import {
  changeFreePeriod,
  changeFreePeriodBulk,
  deactivateUser,
  DEACTIVATED_MESSAGE,
} from "../src/modules/billing/admin";
import { billingBanner } from "../src/modules/billing/banner";
import { DAY_MS } from "../src/modules/billing/config";
import { apiBillingGate } from "../src/modules/billing/gate";
import {
  activeBillingUserWhere,
  BillingRequiredError,
  getBillingInfo,
  getBillingState,
  getUserBillingState,
  EMPTY_BILLING,
  type BillingContext,
  type BillingRow,
} from "../src/modules/billing/state";
import {
  BillingApiError,
  createCheckoutSession,
  createPortalSession,
  handleStripeEvent,
  signStripePayload,
  stripeTransport,
  verifyStripeSignature,
  type StripeEvent,
} from "../src/modules/billing/stripe";
import { runBillingSweep } from "../src/modules/billing/sweep";
import { createCampaign } from "../src/modules/campaigns/service";
import type { CampaignInput } from "../src/modules/campaigns/schema";
import { unipileClient } from "../src/modules/integrations/unipileClient";
import { UNIPILE_PROVIDER, UNIPILE_STATUS } from "../src/modules/integrations/unipileAuth";

function check(condition: unknown, label: string): asserts condition {
  if (!condition) {
    throw new Error(`FAILED: ${label}`);
  }
  console.log(`  ok  ${label}`);
}

async function expectBillingError(run: () => Promise<unknown>, status: number, label: string, code?: string) {
  try {
    await run();
  } catch (error) {
    check(
      error instanceof BillingApiError && error.status === status && (code === undefined || error.code === code),
      `${label} (${status}${code ? ` ${code}` : ""})`,
    );
    return;
  }
  throw new Error(`FAILED: ${label} (no error thrown)`);
}

/** Runs fn and returns the emails the console transport printed (SMTP off). */
async function captureEmails(fn: () => Promise<unknown>): Promise<Array<{ to: string; subject: string }>> {
  const emails: Array<{ to: string; subject: string }> = [];
  const { log, error } = console;
  console.log = (...args: unknown[]) => {
    const text = args.map(String).join(" ");
    const to = /To: (.+)/.exec(text)?.[1]?.trim();
    const subject = /Subject: (.+)/.exec(text)?.[1]?.trim();
    if (to && subject) {
      emails.push({ to, subject });
    }
  };
  console.error = () => undefined;
  try {
    await fn();
  } finally {
    console.log = log;
    console.error = error;
  }
  return emails;
}

/** Runs fn with console.log captured (the console email transport prints there). */
async function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const { log, error } = console;
  console.log = () => undefined;
  console.error = () => undefined;
  try {
    return await fn();
  } finally {
    console.log = log;
    console.error = error;
  }
}

const days = (n: number) => n * DAY_MS;
const at = (base: Date, ms: number) => new Date(base.getTime() + ms);

// --- Stripe mock -------------------------------------------------------------

type StripeCall = { method: string; path: string; params: URLSearchParams };
const stripeCalls: StripeCall[] = [];
const subscriptions = new Map<string, Record<string, unknown>>();

stripeTransport.fetch = async (url, init) => {
  const parsed = new URL(url);
  const pathName = parsed.pathname.replace(/^\/v1/, "");
  const params = new URLSearchParams(typeof init.body === "string" ? init.body : "");
  stripeCalls.push({ method: init.method ?? "GET", path: pathName, params });
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (pathName === "/checkout/sessions") {
    return json(200, { id: "cs_test", url: "https://checkout.stripe.test/cs_test" });
  }
  if (pathName === "/billing_portal/sessions") {
    return json(200, { id: "bps_test", url: "https://billing.stripe.test/p/session" });
  }
  if (pathName === "/prices/price_test_99aud") {
    return json(200, { id: "price_test_99aud", product: "prod_starter", unit_amount: 9900, currency: "aud", recurring: { interval: "month" } });
  }
  const sub = /^\/subscriptions\/(.+)$/.exec(pathName);
  if (sub) {
    const found = subscriptions.get(decodeURIComponent(sub[1]));
    return found ? json(200, found) : json(404, { error: { message: "No such subscription" } });
  }
  return json(404, { error: { message: `Unexpected Stripe call ${pathName}` } });
};

// --- fixtures ----------------------------------------------------------------

const suffix = Date.now().toString();
const createdUserIds: string[] = [];
let eventSeq = 0;

/** A test user; billing fields go into their UserBilling row (none if empty). */
async function createUser(label: string, billing: Partial<BillingRow> = {}, userData: { createdAt?: Date } = {}) {
  const user = await prisma.user.create({
    data: {
      email: `bill-${label}-${suffix}@example.com`,
      name: `Bill ${label}`,
      passwordHash: "test-hash",
      ...userData,
      ...(Object.keys(billing).length > 0 ? { billing: { create: billing } } : {}),
    },
    select: { id: true, email: true, name: true },
  });
  createdUserIds.push(user.id);
  return user;
}

/** The user's UserBilling fields (empty when they have no row). */
async function bill(userId: string): Promise<BillingRow> {
  const row = await prisma.userBilling.findUnique({ where: { userId } });
  return row ?? EMPTY_BILLING;
}

function setBilling(userId: string, data: Partial<BillingRow>) {
  return prisma.userBilling.upsert({ where: { userId }, create: { userId, ...data }, update: data });
}

function stripeEvent(type: string, object: Record<string, unknown>, created = new Date()): StripeEvent {
  eventSeq += 1;
  // The webhook reads the current subscription from Stripe (spec 010, PLN-3).
  if (/^customer\.subscription\.(created|updated)$/.test(type)) {
    subscriptions.set(String(object.id), object);
  }
  return { id: `evt_${suffix}_${eventSeq}`, type, created: Math.floor(created.getTime() / 1000), data: { object } };
}

const campaignInput = (name: string, isActive = true): CampaignInput => ({
  name,
  description: "Campaign used to verify the payment firewall.",
  isActive,
  dailyDiscoverLimit: 5,
  icp: {
    jobTitles: ["CEO", "Founder"],
    industries: ["SaaS"],
    locations: ["Australia"],
    companySize: "11-50",
    keywords: [],
    exclusions: [],
    productService: "Human-approved LinkedIn outreach for B2B teams.",
    tone: "professional",
  },
});

function walk(dir: string, match: (file: string) => boolean, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      walk(full, match, out);
    } else if (match(full)) {
      out.push(full);
    }
  }
  return out;
}

async function main() {
  env.aiProvider = "demo";
  env.openaiApiKey = undefined;
  env.rocketreachApiKey = undefined;
  env.unipileApiKey = undefined;
  delete process.env.SMTP_HOST;
  delete process.env.VERCEL_ENV;
  process.env.AUTH_SECRET ??= "test-billing-secret";
  const saved = {
    BILLING_ENFORCED: process.env.BILLING_ENFORCED,
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
    STRIPE_PRICE_ID: process.env.STRIPE_PRICE_ID,
    STRIPE_PRICE_ID_GROWTH: process.env.STRIPE_PRICE_ID_GROWTH,
    ADMIN_EMAILS: process.env.ADMIN_EMAILS,
    FREE_PERIOD_DAYS: process.env.FREE_PERIOD_DAYS,
    PAYMENT_GRACE_DAYS: process.env.PAYMENT_GRACE_DAYS,
  };
  /** BILLING_ENFORCED: only whether new sign-ups get an end date. */
  const enforce = (on: boolean) => {
    process.env.BILLING_ENFORCED = on ? "true" : "false";
  };
  /** Stripe configured = billing active; without it everyone is exempt. */
  const stripe = (on: boolean) => {
    if (on) {
      process.env.STRIPE_SECRET_KEY = "sk_test_mock";
      process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_mock";
      process.env.STRIPE_PRICE_ID = "price_test_99aud";
    } else {
      delete process.env.STRIPE_PRICE_ID;
    }
  };
  stripe(true);
  delete process.env.STRIPE_PRICE_ID_GROWTH;
  delete process.env.FREE_PERIOD_DAYS;
  delete process.env.PAYMENT_GRACE_DAYS;

  try {
    const admin = await createUser("admin");
    process.env.ADMIN_EMAILS = admin.email;
    enforce(true);

    console.log("State table (spec 006 §5)");
    const now = new Date("2026-12-20T10:00:00Z");
    const ctx: BillingContext = { active: true, graceDays: 30 };
    const base = { email: "u@example.com", freePeriodEndsAt: at(now, days(3)), subscriptionStatus: null, pastDueSince: null };
    check(getBillingState(base, now, { ...ctx, active: false }) === "exempt", "Stripe not configured → exempt");
    check(getBillingState({ ...base, email: admin.email.toUpperCase() }, now, ctx) === "exempt", "admin → exempt");
    check(getBillingState({ ...base, subscriptionStatus: "trialing" }, now, ctx) === "paid", "trialing → paid");
    check(getBillingState({ ...base, subscriptionStatus: "active", freePeriodEndsAt: at(now, -days(90)) }, now, ctx) === "paid", "active → paid, whatever the free period");
    const pd = { ...base, freePeriodEndsAt: at(now, -days(60)), subscriptionStatus: "past_due" };
    check(getBillingState({ ...pd, pastDueSince: at(now, -days(29)) }, now, ctx) === "paid", "past_due day 29 → paid");
    check(getBillingState({ ...pd, pastDueSince: at(now, -days(30)) }, now, ctx) === "on_hold", "past_due day 30 → on_hold (PAY-9)");
    check(getBillingState({ ...pd, pastDueSince: null }, now, ctx) === "paid", "past_due before pastDueSince is stored → paid");
    check(getBillingState({ ...base, subscriptionStatus: "canceled" }, now, ctx) === "free", "canceled, free period left → free");
    check(getBillingState(base, now, ctx) === "free", "no subscription, before end → free");
    check(getBillingState({ ...base, freePeriodEndsAt: now }, now, ctx) === "on_hold", "at the end → on_hold");
    check(getBillingState({ ...base, subscriptionStatus: "unpaid", freePeriodEndsAt: at(now, -1) }, now, ctx) === "on_hold", "unpaid after the free period → on_hold");
    check(getBillingState({ ...base, freePeriodEndsAt: null }, now, ctx) === "exempt", "no end date → exempt (not billed)");
    check(getBillingState({ ...base, freePeriodEndsAt: null, subscriptionStatus: "active" }, now, ctx) === "paid", "no end date but subscribed → paid");

    console.log("PAY-1: free period for new users");
    const registered = await registerUser({ name: "Bill New", email: `bill-new-${suffix}@example.com`, password: "password123" });
    createdUserIds.push(registered.id);
    const newUser = await prisma.user.findUniqueOrThrow({ where: { id: registered.id } });
    const newEnd = (await bill(registered.id)).freePeriodEndsAt!;
    check(Math.abs(newEnd.getTime() - (newUser.createdAt.getTime() + days(7))) < 5000, "BILLING_ENFORCED=true: sign-up gets an end date of sign-up + 7 days");
    check((await getUserBillingState(registered.id)) === "free", "a new user is free");
    check((await getUserBillingState(registered.id, newEnd)) === "on_hold", "at the end without a card → on_hold");
    enforce(false);
    const unbilled = await registerUser({ name: "Bill Off", email: `bill-off-${suffix}@example.com`, password: "password123" });
    createdUserIds.push(unbilled.id);
    check((await prisma.userBilling.count({ where: { userId: unbilled.id } })) === 0, "BILLING_ENFORCED=false: sign-up gets no end date");
    check((await getUserBillingState(unbilled.id, at(new Date(), days(400)))) === "exempt", "…and is never billed");

    console.log("PAY-11: what turns billing on and off");
    check(
      (await getUserBillingState(registered.id, at(newEnd, days(1)))) === "on_hold",
      "BILLING_ENFORCED=false does not exempt users who already have an end date",
    );
    enforce(true);
    stripe(false);
    check((await getUserBillingState(registered.id, at(newEnd, days(30)))) === "exempt", "Stripe not fully configured → everyone exempt (demo mode)");
    stripe(true);

    console.log("PAY-2: existing users (bulk action)");
    const old = await createUser("old", {}, { createdAt: new Date("2025-03-01T00:00:00Z") });
    const recent = await createUser("recent", {}, { createdAt: at(new Date(), -days(2)) });
    check((await getUserBillingState(old.id)) === "exempt" && (await getBillingInfo(old.id))?.freePeriodEndsAt === null, "existing users without an end date are not billed");
    const bulkEnd = at(new Date(), days(7));
    let bulk: Awaited<ReturnType<typeof changeFreePeriodBulk>> | null = null;
    const startedEmails = await captureEmails(async () => {
      bulk = await changeFreePeriodBulk(admin.id, {
        userIds: [old.id, recent.id, "missing-user"],
        until: bulkEnd.toISOString(),
        note: "Billing launch",
      });
    });
    check(bulk!.updated.length === 2 && bulk!.failed.length === 1 && bulk!.failed[0].userId === "missing-user", "bulk: 2 updated, an unknown user is reported, not fatal");
    check(
      (await getBillingInfo(old.id))?.freePeriodEndsAt === bulkEnd.toISOString() && (await getBillingInfo(recent.id))?.freePeriodEndsAt === bulkEnd.toISOString(),
      "both get the same end date, whatever their sign-up date",
    );
    check((await getUserBillingState(old.id)) === "free" && (await getUserBillingState(old.id, bulkEnd)) === "on_hold", "…free until then, on hold after");
    check(
      (await prisma.billingEvent.count({ where: { userId: { in: [old.id, recent.id] }, type: "free_period_changed", actorUserId: admin.id, note: "Billing launch" } })) === 2,
      "a free_period_changed event per user, with admin and note",
    );
    check(
      startedEmails.filter((e) => e.subject === "Prospect Ninja is moving to a paid plan").map((e) => e.to).sort().join() === [old.email, recent.email].sort().join(),
      "each gets the 'moving to a paid plan' email with their date, once",
    );
    await expectBillingError(() => changeFreePeriodBulk(admin.id, { userIds: [], until: bulkEnd.toISOString() }), 400, "bulk with no users");
    await expectBillingError(
      () => changeFreePeriodBulk(admin.id, { userIds: [old.id], until: at(new Date(), days(366)).toISOString() }),
      400,
      "bulk more than 365 days ahead",
    );
    const laterEmails = await captureEmails(() =>
      changeFreePeriodBulk(admin.id, { userIds: [old.id], until: at(bulkEnd, days(3)).toISOString() }),
    );
    check(laterEmails.length === 1 && laterEmails[0].subject === "You have more free days of Prospect Ninja", "a later extension sends the 'more free days' email instead");

    console.log("PAY-3: Checkout");
    const free3 = await createUser("free3", { freePeriodEndsAt: at(new Date(), days(4)) });
    stripeCalls.length = 0;
    const checkout = await createCheckoutSession(free3.id, "starter");
    const call = stripeCalls.find((c) => c.path === "/checkout/sessions")!;
    check(checkout.url.startsWith("https://checkout.stripe.test/"), "returns the Stripe Checkout URL");
    check(call.params.get("mode") === "subscription" && call.params.get("line_items[0][price]") === "price_test_99aud", "subscription mode, the AUD $99/month price");
    check(call.params.get("client_reference_id") === free3.id, "client_reference_id is the user");
    const free3End = (await bill(free3.id)).freePeriodEndsAt!;
    check(
      call.params.get("subscription_data[trial_end]") === String(Math.floor(free3End.getTime() / 1000)),
      "free user: trial ends at freePeriodEndsAt (first charge on day 7)",
    );
    check(![...call.params.keys()].some((key) => /card|cvc|exp/i.test(key)), "no card details in our request");
    const held3 = await createUser("held3", { freePeriodEndsAt: at(new Date(), -days(1)) });
    stripeCalls.length = 0;
    await createCheckoutSession(held3.id, "starter");
    check(!stripeCalls[0].params.has("subscription_data[trial_end]"), "on-hold user: no trial, charged at once");
    const soon3 = await createUser("soon3", { freePeriodEndsAt: at(new Date(), days(1)) });
    stripeCalls.length = 0;
    await createCheckoutSession(soon3.id, "starter");
    const soonTrial = Number(stripeCalls[0].params.get("subscription_data[trial_end]")) * 1000;
    check(soonTrial - Date.now() >= 48 * 3600 * 1000, "under 48h left: Checkout gets its 48h minimum (aligned on completion)");
    const before = await bill(held3.id);
    check(before.stripeCustomerId === null && before.subscriptionStatus === null, "abandoned Checkout changes nothing");

    console.log("PAY-9: webhooks");
    const secret = process.env.STRIPE_WEBHOOK_SECRET!;
    const body = JSON.stringify({ id: "evt_x", type: "invoice.paid", data: { object: {} } });
    check(verifyStripeSignature(body, signStripePayload(body, secret), secret), "valid signature accepted");
    check(!verifyStripeSignature(body, null, secret), "missing signature rejected");
    check(!verifyStripeSignature(body, signStripePayload(body, "whsec_wrong"), secret), "wrong secret rejected");
    check(!verifyStripeSignature(`${body} `, signStripePayload(body, secret), secret), "tampered body rejected");
    check(!verifyStripeSignature(body, signStripePayload(body, secret, at(new Date(), -10 * 60_000)), secret), "old timestamp rejected");

    // on-hold user completes Checkout → paid as soon as the webhook arrives
    subscriptions.set(`sub_held3_${suffix}`, {
      id: `sub_held3_${suffix}`,
      customer: `cus_held3_${suffix}`,
      status: "active",
      cancel_at_period_end: false,
      items: { data: [{ current_period_end: Math.floor(at(new Date(), days(30)).getTime() / 1000) }] },
    });
    const completed = stripeEvent("checkout.session.completed", {
      id: "cs_1",
      mode: "subscription",
      client_reference_id: held3.id,
      customer: `cus_held3_${suffix}`,
      subscription: `sub_held3_${suffix}`,
    });
    check((await handleStripeEvent(completed)).applied, "checkout.session.completed applied");
    check((await getUserBillingState(held3.id)) === "paid", "PAY-3: on-hold user is paid once the webhook arrives");
    check((await apiBillingGate({ id: held3.id })) === null, "…and every gated route works again");
    check(!(await handleStripeEvent(completed)).applied, "the same event twice is applied once");
    check(
      (await prisma.billingEvent.count({ where: { externalId: completed.id } })) === 1,
      "Stripe event ID stored once",
    );

    // free user with < 48h: trial_end moved back to the real end
    subscriptions.set(`sub_soon3_${suffix}`, {
      id: `sub_soon3_${suffix}`,
      customer: `cus_soon3_${suffix}`,
      status: "trialing",
      current_period_end: Math.floor(soonTrial / 1000),
    });
    stripeCalls.length = 0;
    await handleStripeEvent(
      stripeEvent("checkout.session.completed", {
        mode: "subscription",
        client_reference_id: soon3.id,
        customer: `cus_soon3_${suffix}`,
        subscription: `sub_soon3_${suffix}`,
      }),
    );
    const align = stripeCalls.find((c) => c.method === "POST" && c.path === `/subscriptions/sub_soon3_${suffix}`);
    const soonEnd = (await bill(soon3.id)).freePeriodEndsAt!;
    check(align?.params.get("trial_end") === String(Math.floor(soonEnd.getTime() / 1000)), "short trial moved back to freePeriodEndsAt");
    check((await getUserBillingState(soon3.id)) === "paid", "free user with a card on file (trialing) → paid");

    // unknown customer, unrelated event, users matched never by email
    const stray = await handleStripeEvent(
      stripeEvent("customer.subscription.updated", { id: "sub_x", customer: "cus_unknown", status: "active" }),
    );
    check(!stray.applied && stray.reason === "no_user", "unknown customer is ignored (no match by email)");

    // failed payment → past_due, grace, recovery
    const pay = await createUser("pay", {
      freePeriodEndsAt: at(new Date(), -days(40)),
      stripeCustomerId: `cus_pay_${suffix}`,
      stripeSubscriptionId: `sub_pay_${suffix}`,
      subscriptionStatus: "active",
    });
    const day0 = new Date();
    await quietly(() =>
      handleStripeEvent(stripeEvent("invoice.payment_failed", { id: "in_1", customer: `cus_pay_${suffix}`, subscription: `sub_pay_${suffix}` }, day0)),
    );
    await handleStripeEvent(
      stripeEvent("customer.subscription.updated", { id: `sub_pay_${suffix}`, customer: `cus_pay_${suffix}`, status: "past_due" }, day0),
    );
    const pastDue = await bill(pay.id);
    check(pastDue.subscriptionStatus === "past_due" && pastDue.pastDueSince !== null, "past_due stored with pastDueSince");
    check(
      (await prisma.billingEvent.count({ where: { userId: pay.id, type: "payment_failed_sent" } })) === 1,
      "payment-failed email sent and recorded",
    );
    await quietly(() =>
      handleStripeEvent(stripeEvent("invoice.payment_failed", { id: "in_1", customer: `cus_pay_${suffix}`, subscription: `sub_pay_${suffix}` }, at(day0, days(3)))),
    );
    check(
      (await prisma.billingEvent.count({ where: { userId: pay.id, type: "payment_failed_sent" } })) === 1,
      "a Stripe retry that fails again sends no second email",
    );
    const since = pastDue.pastDueSince!;
    check((await getUserBillingState(pay.id, at(since, days(29)))) === "paid", "day 29 of failed payments → still paid");
    const bannerInfo = await getBillingInfo(pay.id, at(since, days(1)));
    const pdBanner = billingBanner(bannerInfo);
    check(
      pdBanner?.kind === "past_due" && pdBanner.graceEndsAt === at(since, days(30)).toISOString(),
      "PAY-5: past_due banner says update by pastDueSince + 30 days",
    );
    check((await getUserBillingState(pay.id, at(since, days(30)))) === "on_hold", "day 30 → on_hold although Stripe still says past_due");
    await handleStripeEvent(stripeEvent("invoice.paid", { id: "in_2", customer: `cus_pay_${suffix}` }, at(day0, days(12))));
    await handleStripeEvent(
      stripeEvent("customer.subscription.updated", { id: `sub_pay_${suffix}`, customer: `cus_pay_${suffix}`, status: "active" }, at(day0, days(12))),
    );
    const recovered = await bill(pay.id);
    check(recovered.pastDueSince === null && recovered.subscriptionStatus === "active", "paid on day 12 → pastDueSince cleared");
    check(billingBanner(await getBillingInfo(pay.id)) === null, "…and the banner disappears");

    console.log("PAY-4: manage and cancel");
    await expectBillingError(() => createPortalSession(free3.id), 409, "Portal without a customer", "no_customer");
    check((await createPortalSession(pay.id)).url.startsWith("https://billing.stripe.test/"), "Portal URL for a customer");
    await expectBillingError(() => createCheckoutSession(pay.id, "starter"), 409, "Checkout while subscribed", "already_subscribed");
    const periodEnd = at(new Date(), days(20));
    await handleStripeEvent(
      stripeEvent("customer.subscription.updated", {
        id: `sub_pay_${suffix}`,
        customer: `cus_pay_${suffix}`,
        status: "active",
        cancel_at_period_end: true,
        current_period_end: Math.floor(periodEnd.getTime() / 1000),
      }),
    );
    check((await getUserBillingState(pay.id)) === "paid", "cancelled at period end: still paid until then");
    await handleStripeEvent(stripeEvent("customer.subscription.deleted", { id: `sub_pay_${suffix}`, customer: `cus_pay_${suffix}`, status: "canceled" }));
    check((await getUserBillingState(pay.id)) === "on_hold", "after the subscription ends → on_hold");
    stripeCalls.length = 0;
    await createCheckoutSession(pay.id, "starter");
    check(
      stripeCalls[0].params.get("customer") === `cus_pay_${suffix}` && !stripeCalls[0].params.has("subscription_data[trial_end]"),
      "re-subscribing reuses the customer and charges at once",
    );
    // A late event for the old subscription doesn't overwrite a newer one.
    subscriptions.set(`sub_pay2_${suffix}`, { id: `sub_pay2_${suffix}`, customer: `cus_pay_${suffix}`, status: "active" });
    await handleStripeEvent(
      stripeEvent("checkout.session.completed", { mode: "subscription", client_reference_id: pay.id, customer: `cus_pay_${suffix}`, subscription: `sub_pay2_${suffix}` }),
    );
    await handleStripeEvent(stripeEvent("customer.subscription.deleted", { id: `sub_pay_${suffix}`, customer: `cus_pay_${suffix}` }));
    check((await getUserBillingState(pay.id)) === "paid", "re-subscribed → paid; a late event for the old subscription is ignored");
    // Trialing cancel: never charged, on hold from the free period end.
    const trial = await createUser("trial", {
      freePeriodEndsAt: at(new Date(), days(3)),
      stripeCustomerId: `cus_trial_${suffix}`,
      stripeSubscriptionId: `sub_trial_${suffix}`,
      subscriptionStatus: "trialing",
    });
    const trialEnd = (await bill(trial.id)).freePeriodEndsAt!;
    await handleStripeEvent(stripeEvent("customer.subscription.updated", { id: `sub_trial_${suffix}`, customer: `cus_trial_${suffix}`, status: "trialing", cancel_at_period_end: true }));
    check((await getUserBillingState(trial.id)) === "paid", "trialing + cancelled: paid until the free period ends");
    await handleStripeEvent(stripeEvent("customer.subscription.deleted", { id: `sub_trial_${suffix}`, customer: `cus_trial_${suffix}` }));
    check((await getUserBillingState(trial.id, at(trialEnd, -60_000))) === "free", "after the trial subscription ends: free until day 7");
    check((await getUserBillingState(trial.id, trialEnd)) === "on_hold", "…and on_hold from day 7");

    console.log("PAY-5: banners");
    const free5 = await createUser("free5", { freePeriodEndsAt: at(new Date(), days(5) - 60_000) });
    const b5 = billingBanner(await getBillingInfo(free5.id));
    check(b5?.kind === "free" && b5.daysLeft === 5 && b5.tone === "neutral", "5 days left → neutral banner");
    const free1 = await createUser("free1", { freePeriodEndsAt: at(new Date(), days(1) - 60_000) });
    const b1 = billingBanner(await getBillingInfo(free1.id));
    check(b1?.kind === "free" && b1.daysLeft === 1 && b1.tone === "warn", "1 day left → warning banner");
    const b2 = billingBanner({ state: "free", daysLeft: 2, subscriptionStatus: null, graceEndsAt: null });
    check(b2?.tone === "warn", "2 days left → warning banner");
    check(billingBanner({ state: "paid", daysLeft: 0, subscriptionStatus: "active", graceEndsAt: null }) === null, "paid → no banner");
    check(billingBanner({ state: "exempt", daysLeft: null, subscriptionStatus: null, graceEndsAt: null }) === null, "exempt → no banner");

    console.log("PAY-6: what a hold blocks");
    const held = await createUser("held", { freePeriodEndsAt: at(new Date(), days(3)) });
    const campaignA = await createCampaign(held.id, campaignInput("A (active)"));
    const campaignB = await createCampaign(held.id, campaignInput("B (paused)", false));
    await setBilling(held.id, { freePeriodEndsAt: at(new Date(), -60_000) });
    const gate = await apiBillingGate({ id: held.id });
    check(gate?.status === 402, "gated /api/v1 route → 402");
    const gateBody = (await gate!.json()) as { error: string; code: string };
    check(
      gateBody.code === "billing_required" && gateBody.error === "Your free period has ended. Add a card to continue.",
      "402 body is { error, code: billing_required }",
    );
    check((await apiBillingGate({ id: held.id }, { allowOnHold: true })) === null, "allow-listed routes still work");
    check((await apiBillingGate({ id: free5.id })) === null, "free user passes");
    check((await apiBillingGate({ id: admin.id })) === null, "admin (exempt) passes");
    check(fromUnknownError(new BillingRequiredError()).status === 402, "BillingRequiredError maps to 402 in lib/http.ts");

    const activeWhere = await activeBillingUserWhere();
    const fanOut = await prisma.campaign.findMany({
      where: { isActive: true, userId: { in: createdUserIds }, ...(activeWhere ? { user: activeWhere } : {}) },
      select: { id: true },
    });
    check(!fanOut.some((c) => c.id === campaignA.id), "scheduled discovery skips the held user's campaigns");
    const unipileCalls: string[] = [];
    const realClient = { ...unipileClient };
    for (const key of Object.keys(unipileClient) as Array<keyof typeof unipileClient>) {
      const original = realClient[key] as (...args: unknown[]) => unknown;
      (unipileClient as Record<string, unknown>)[key] = (...args: unknown[]) => {
        unipileCalls.push(key);
        return original(...args);
      };
    }
    const queued = await prepareCampaignDiscovery(campaignA.id);
    check(queued === null, "a discovery queued before the hold exits");
    check((await prisma.discoveryRun.count({ where: { campaignId: campaignA.id } })) === 0, "no DiscoveryRun created");
    check(unipileCalls.length === 0, "no Unipile call");
    Object.assign(unipileClient, realClient);

    // A prospect queued for drafting before the hold: exits without an AI call.
    const prospect = await prisma.prospect.create({
      data: {
        userId: held.id,
        campaignId: campaignA.id,
        provider: "demo",
        externalId: `held-${suffix}`,
        linkedinUrl: `https://www.linkedin.com/in/held-${suffix}`,
        fullName: "Held Prospect",
        matchReasons: [],
        rawProfile: {},
      },
    });
    const draft = await runProspectDraft(prospect.id);
    check(draft.skipped && "reason" in draft && draft.reason === "billing_hold", "queued draft generation exits on hold");
    check((await prisma.outreachMessage.count({ where: { prospectId: prospect.id } })) === 0, "no draft written (no AI call)");

    // Lifting the hold: A runs again, B stays paused.
    const campaigns = await prisma.campaign.findMany({ where: { userId: held.id }, select: { id: true, isActive: true } });
    check(
      campaigns.find((c) => c.id === campaignA.id)?.isActive === true && campaigns.find((c) => c.id === campaignB.id)?.isActive === false,
      "the hold does not change Campaign.isActive",
    );
    await quietly(() => changeFreePeriod(admin.id, held.id, { days: 7 }));
    const afterWhere = await activeBillingUserWhere();
    const fanOut2 = await prisma.campaign.findMany({
      where: { isActive: true, userId: held.id, ...(afterWhere ? { user: afterWhere } : {}) },
      select: { id: true },
    });
    check(fanOut2.length === 1 && fanOut2[0].id === campaignA.id, "hold lifted: A runs again, B is still paused");

    console.log("PAY-6: one gate, explicit allow-list (static)");
    const root = path.join(__dirname, "..");
    const apiRoutes = walk(path.join(root, "src/app/api/v1"), (f) => f.endsWith("route.ts"));
    const publicRoutes = ["register", "password-reset"];
    const allowList = [
      "src/app/api/v1/billing/route.ts",
      "src/app/api/v1/billing/checkout/route.ts",
      "src/app/api/v1/billing/portal/route.ts",
      "src/app/api/v1/billing/plan/route.ts",
      "src/app/api/v1/integrations/route.ts",
      "src/app/api/v1/integrations/unipile/route.ts",
    ];
    for (const file of apiRoutes) {
      const rel = path.relative(root, file);
      const source = readFileSync(file, "utf8");
      if (publicRoutes.some((p) => rel.includes(`/v1/${p}`))) {
        continue;
      }
      const handlers = (source.match(/export async function (GET|POST|PUT|PATCH|DELETE)/g) ?? []).length;
      const gates = (source.match(/await getApiUser\(/g) ?? []).length;
      if (handlers !== gates) {
        throw new Error(`FAILED: ${rel} has ${handlers} handlers but ${gates} getApiUser() calls`);
      }
      if (source.includes("allowOnHold") && !allowList.includes(rel)) {
        throw new Error(`FAILED: ${rel} bypasses the billing gate but is not on the allow-list`);
      }
    }
    check(true, `every /api/v1 handler goes through getApiUser() (${apiRoutes.length} route files); only the allow-list skips the hold`);
    const appDir = path.join(root, "src/app/(main)/(app)");
    const openPages = readdirSync(appDir).filter((name) => statSync(path.join(appDir, name)).isDirectory() && name !== "(active)");
    check(
      openPages.sort().join(",") === "billing,settings",
      "only /billing and /settings sit outside the (active) group, whose layout shows the hold screen",
    );
    const pageFiles = walk(appDir, (f) => f.endsWith("page.tsx"));
    for (const file of pageFiles) {
      const rel = path.relative(appDir, file);
      const source = readFileSync(file, "utf8");
      const open = rel.startsWith("billing") || rel.startsWith("settings");
      if (source.includes("allowOnHold") !== open) {
        throw new Error(`FAILED: ${rel} ${open ? "should" : "must not"} pass allowOnHold to requireUser`);
      }
    }
    check(true, "gated pages call requireUser() without allowOnHold");

    console.log("PAY-7: deactivate user");
    env.unipileApiKey = "test-unipile-key";
    const deleted: string[] = [];
    let unipileFails = 0;
    unipileClient.deleteAccount = async (accountId: string) => {
      if (unipileFails) {
        throw Object.assign(new Error("Unipile 500"), { status: unipileFails });
      }
      deleted.push(accountId);
      return { success: true };
    };
    const linkUser = async (userId: string, account: string) =>
      prisma.integrationConnection.create({
        data: { userId, provider: UNIPILE_PROVIDER, status: UNIPILE_STATUS.connected, externalAccountId: account, connectedAt: new Date() },
      });
    const held7 = await createUser("held7", { freePeriodEndsAt: at(new Date(), -days(2)) });
    await linkUser(held7.id, `acc_held7_${suffix}`);
    const out7 = await deactivateUser(admin.id, held7.id, { note: "Never paid" });
    const conn7 = await prisma.integrationConnection.findUniqueOrThrow({ where: { userId_provider: { userId: held7.id, provider: UNIPILE_PROVIDER } } });
    check(deleted.includes(`acc_held7_${suffix}`), "DELETE /accounts/{id} called at Unipile");
    check(conn7.status === UNIPILE_STATUS.notConnected && conn7.externalAccountId === null, "connection is not connected");
    check(conn7.lastError === DEACTIVATED_MESSAGE && out7.connection.lastError === DEACTIVATED_MESSAGE, "…with the admin message");
    const ev7 = await prisma.billingEvent.findFirst({ where: { userId: held7.id, type: "user_deactivated" } });
    check(ev7?.actorUserId === admin.id && ev7.note === "Never paid", "user_deactivated event with admin and note");

    const free7 = await createUser("free7", { freePeriodEndsAt: at(new Date(), days(5)) });
    await linkUser(free7.id, `acc_free7_${suffix}`);
    const out7b = await deactivateUser(admin.id, free7.id, {});
    check(out7b.state === "on_hold" && deleted.includes(`acc_free7_${suffix}`), "free user: on_hold at once and unlinked");

    const paid7 = await createUser("paid7", { subscriptionStatus: "active", freePeriodEndsAt: at(new Date(), -days(30)) });
    await linkUser(paid7.id, `acc_paid7_${suffix}`);
    await expectBillingError(() => deactivateUser(admin.id, paid7.id, {}), 409, "paid user can't be deactivated", "subscription_active");
    check(!deleted.includes(`acc_paid7_${suffix}`), "…and nothing changed");

    const fail7 = await createUser("fail7", { freePeriodEndsAt: at(new Date(), days(5)) });
    await linkUser(fail7.id, `acc_fail7_${suffix}`);
    const fail7Before = (await bill(fail7.id)).freePeriodEndsAt;
    unipileFails = 500;
    await quietly(() => expectBillingError(() => deactivateUser(admin.id, fail7.id, {}), 502, "Unipile 500 → 502", "unipile_error"));
    const fail7After = await prisma.user.findUniqueOrThrow({ where: { id: fail7.id }, include: { connections: true, billing: true } });
    check(
      fail7After.billing?.freePeriodEndsAt?.getTime() === fail7Before?.getTime() &&
        fail7After.connections.find((c) => c.provider === UNIPILE_PROVIDER)?.externalAccountId === `acc_fail7_${suffix}`,
      "…neither the connection nor the free period changed",
    );
    unipileFails = 404;
    await deactivateUser(admin.id, fail7.id, {});
    check(
      (await prisma.integrationConnection.findFirstOrThrow({ where: { userId: fail7.id, provider: UNIPILE_PROVIDER } })).externalAccountId === null,
      "Unipile 404 (already gone) counts as success",
    );
    unipileFails = 0;
    unipileClient.deleteAccount = realClient.deleteAccount;
    env.unipileApiKey = undefined;
    // Comes back by paying: free to link again (LINK-1) — the link route is gated only by billing.
    await setBilling(held7.id, { subscriptionStatus: "active" });
    check((await apiBillingGate({ id: held7.id })) === null, "deactivated user who pays can use the link route again");
    check((await prisma.prospect.count({ where: { userId: held.id } })) === 1, "data is kept on hold");

    console.log("PAY-8: extend or end the free period");
    const ext = await createUser("ext", { freePeriodEndsAt: at(new Date(), -days(3)) });
    const t8 = new Date();
    const r8 = await quietly(() => changeFreePeriod(admin.id, ext.id, { days: 7, note: "Trial extension" }, t8));
    check(r8.freePeriodEndsAt === at(t8, days(7)).toISOString() && r8.state === "free", "on hold 3 days, +7 → now + 7 days, free");
    const ev8 = await prisma.billingEvent.findFirst({ where: { userId: ext.id, type: "free_period_changed" }, orderBy: { createdAt: "desc" } });
    check(ev8?.actorUserId === admin.id && ev8.note === "Trial extension" && ev8.oldEndsAt !== null, "free_period_changed with admin, old/new end, note");
    const two = await createUser("two", { freePeriodEndsAt: at(t8, days(2)) });
    const r8b = await quietly(() => changeFreePeriod(admin.id, two.id, { days: 14 }, t8));
    check(r8b.freePeriodEndsAt === at(t8, days(16)).toISOString(), "2 days left, +14 → 16 days left");
    const linked8 = await createUser("linked8", { freePeriodEndsAt: at(t8, days(4)) });
    await linkUser(linked8.id, `acc_linked8_${suffix}`);
    const r8c = await changeFreePeriod(admin.id, linked8.id, { until: at(t8, -days(1)).toISOString() }, t8);
    check(r8c.state === "on_hold", "Set date to yesterday → on_hold at once");
    check(
      (await prisma.integrationConnection.findFirstOrThrow({ where: { userId: linked8.id, provider: UNIPILE_PROVIDER } })).externalAccountId !== null,
      "…and the Unipile link is untouched",
    );
    await expectBillingError(() => changeFreePeriod(admin.id, two.id, { until: at(t8, days(366)).toISOString() }, t8), 400, "more than 365 days ahead");
    await expectBillingError(() => changeFreePeriod(admin.id, two.id, { days: 10 }, t8), 400, "days other than 7/14/30");
    await expectBillingError(() => changeFreePeriod(admin.id, two.id, { days: 7, note: "x".repeat(501) }, t8), 400, "note over 500 chars");
    check(
      (await bill(two.id)).freePeriodEndsAt?.toISOString() === r8b.freePeriodEndsAt,
      "refused changes change nothing",
    );
    const adminRoutes = walk(path.join(root, "src/app/api/admin/billing"), (f) => f.endsWith("route.ts"));
    check(
      adminRoutes.length === 5 && adminRoutes.every((f) => readFileSync(f, "utf8").includes("await requireAdminApi()")),
      "admin billing API is behind requireAdminApi (404 for non-admins)",
    );

    console.log("PAY-10: billing sweep");
    const sweepUser = await createUser("sweep", { freePeriodEndsAt: at(new Date(), days(7)) });
    const sweepScope = { userWhere: { id: sweepUser.id } };
    const end10 = (await bill(sweepUser.id)).freePeriodEndsAt!;
    await quietly(async () => {
      for (let hour = 0; hour <= 8 * 24; hour += 1) {
        await runBillingSweep(at(new Date(), hour * 3600_000), sweepScope);
      }
    });
    const count = (type: string) => prisma.billingEvent.count({ where: { userId: sweepUser.id, type } });
    check((await count("reminder_sent")) === 1, "hourly for a whole free period: exactly one reminder");
    check((await count("hold_email_sent")) === 1, "…and exactly one hold email");
    check((await getUserBillingState(sweepUser.id, at(end10, 1))) === "on_hold", "the hold doesn't depend on the job");
    await quietly(() => changeFreePeriod(admin.id, sweepUser.id, { days: 7 }, at(end10, days(1))));
    await quietly(async () => {
      for (let hour = 24; hour <= 8 * 24; hour += 6) {
        await runBillingSweep(at(end10, hour * 3600_000), sweepScope);
      }
    });
    check((await count("reminder_sent")) === 2, "after an extension: a new reminder before the new end");
    check((await count("hold_email_sent")) === 2, "…and a new hold email when that ends");
    const grace = await createUser("grace", { subscriptionStatus: "past_due", pastDueSince: at(new Date(), -days(23) - 60_000), freePeriodEndsAt: at(new Date(), -days(60)) });
    await quietly(() => runBillingSweep(new Date(), { userWhere: { id: grace.id } }));
    await quietly(() => runBillingSweep(at(new Date(), 3600_000), { userWhere: { id: grace.id } }));
    check(
      (await prisma.billingEvent.count({ where: { userId: grace.id, type: "grace_ending_sent" } })) === 1,
      "grace-ending email once, 7 days before the grace ends",
    );
    stripe(false);
    const off = await runBillingSweep(new Date(), sweepScope);
    check(!off.active, "sweep does nothing when billing is not active (no Stripe)");

    console.log("\nAll billing checks passed.");
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
