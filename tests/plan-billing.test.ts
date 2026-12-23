/** Spec 010, part 2: Stripe products, trial plans, Checkout and the plan form's data. Stripe is mocked. */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextUtcMidnight } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { registerUser } from "@/modules/auth/register";
import { DAY_MS, signUpPlans } from "@/modules/billing/config";
import { renderBillingEmail } from "@/modules/billing/emails";
import { getUserPlan } from "@/modules/billing/plans";
import { clearPriceCache, getPlanOptions, priceLabel } from "@/modules/billing/prices";
import { getBillingInfo, getUserBillingState } from "@/modules/billing/state";
import { createCheckoutSession, handleStripeEvent, stripeTransport } from "@/modules/billing/stripe";
import { switchTrialPlan } from "@/modules/billing/switchPlan";
import { createCampaign } from "@/modules/campaigns/service";
import { getDiscoveryQuota } from "@/modules/prospects/service";
import { campaignInput, createUser, createdUserIds, deleteCreatedUsers, hasDatabase, testEmail } from "./support/db";

const PRICES: Record<string, object> = {
  price_starter: { id: "price_starter", product: "prod_starter", unit_amount: 9900, currency: "aud", recurring: { interval: "month" } },
  price_growth: { id: "price_growth", product: "prod_growth", unit_amount: 19950, currency: "aud", recurring: { interval: "month" } },
};
let calls: Array<{ method: string; path: string; params: URLSearchParams }> = [];
let subscriptions: Record<string, object> = {};
let pricesDown = false;
const realFetch = stripeTransport.fetch;

beforeEach(() => {
  process.env.STRIPE_SECRET_KEY = "sk_test_fake";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_fake";
  process.env.STRIPE_PRICE_ID = "price_starter";
  process.env.STRIPE_PRICE_ID_GROWTH = "price_growth";
  process.env.BILLING_ENFORCED = "true";
  calls = [];
  subscriptions = {};
  pricesDown = false;
  clearPriceCache();
  stripeTransport.fetch = async (url, init) => {
    const path = new URL(url).pathname.replace("/v1", "");
    calls.push({ method: init.method ?? "GET", path, params: new URLSearchParams(String(init.body ?? "")) });
    const [, kind, id] = path.split("/");
    const found =
      kind === "prices" && !pricesDown
        ? PRICES[id]
        : kind === "subscriptions"
          ? subscriptions[id]
          : path === "/checkout/sessions"
            ? { url: "https://checkout.stripe.test/x" }
            : undefined;
    return Response.json(found ?? { error: { message: "nope" } }, { status: found ? 200 : 503 });
  };
});
afterEach(() => {
  stripeTransport.fetch = realFetch;
  for (const name of ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_PRICE_ID", "STRIPE_PRICE_ID_GROWTH"]) {
    delete process.env[name];
  }
  process.env.BILLING_ENFORCED = "false";
  vi.restoreAllMocks();
});

describe("prices and forms", () => {
  it("reads both prices from Stripe once, then from the cache", async () => {
    const options = await getPlanOptions();
    await getPlanOptions();

    expect(options.map((o) => [o.id, o.price?.label])).toEqual([
      ["starter", "AUD $99/month"],
      ["growth", "AUD $199.50/month"],
    ]);
    expect(calls).toHaveLength(2);
  });

  it("shows the plans without prices when Stripe is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    pricesDown = true;

    expect((await getPlanOptions()).map((o) => [o.id, o.price])).toEqual([["starter", null], ["growth", null]]);
  });

  it("doesn't offer Growth without its price", async () => {
    delete process.env.STRIPE_PRICE_ID_GROWTH;

    expect((await getPlanOptions()).map((o) => o.id)).toEqual(["starter"]);
    expect(signUpPlans()).toEqual(["starter"]);
  });

  it("formats currencies without cents", () => {
    expect(priceLabel({ unit_amount: 9900, currency: "jpy", recurring: { interval: "year" } })).toBe("JPY ¥9,900/year");
  });

  it("asks for a plan at sign-up only when sign-ups are billed", () => {
    expect(signUpPlans()).toEqual(["starter", "growth"]);
    process.env.BILLING_ENFORCED = "false";
    expect(signUpPlans()).toEqual([]);
    process.env.BILLING_ENFORCED = "true";
    delete process.env.STRIPE_SECRET_KEY;
    expect(signUpPlans()).toEqual([]);
  });

  it("says 'Choose a plan' in emails, with no price", () => {
    const end = new Date("2026-12-30T00:00:00Z");
    for (const template of [
      { kind: "started", freePeriodEndsAt: end },
      { kind: "reminder", freePeriodEndsAt: end },
      { kind: "hold", subscriptionEnded: false },
    ] as const) {
      const { text } = renderBillingEmail(template, "Sam");
      expect(text).toContain("Choose a plan");
      expect(text).toContain("/billing");
      expect(text).not.toContain("$");
    }
  });
});

describe.skipIf(!hasDatabase)("plans and Stripe", () => {
  afterAll(deleteCreatedUsers);

  let sequence = 0;
  const unique = () => `${Date.now()}_${(sequence += 1)}`;
  const past = () => new Date(Date.now() - 1000);
  const soon = () => new Date(Date.now() + 5 * DAY_MS);
  const event = (type: string, object: Record<string, unknown>) => ({
    id: `evt_${unique()}`,
    type,
    created: Math.floor(Date.now() / 1000),
    data: { object },
  });
  /** Puts a subscription in the fake Stripe. */
  const subscription = (plan: string, data: Record<string, unknown> = {}) => {
    const id = `sub_${unique()}`;
    const value = {
      id,
      customer: `cus_${id}`,
      status: "active",
      items: { data: [{ price: PRICES[`price_${plan}`] ?? { id: `price_${plan}`, product: `prod_${plan}` } }] },
      ...data,
    };
    subscriptions[id] = value;
    return value;
  };
  const checkoutDone = (userId: string, sub: ReturnType<typeof subscription>) =>
    event("checkout.session.completed", {
      mode: "subscription",
      client_reference_id: userId,
      customer: sub.customer,
      subscription: sub.id,
    });
  const row = (userId: string) => prisma.userBilling.findUniqueOrThrow({ where: { userId } });
  const signUp = async (plan?: unknown) => {
    const user = await registerUser({ name: "Plan Tester", email: testEmail("signup"), password: "password123", plan });
    createdUserIds.push(user.id);
    return user;
  };

  it("sign-up: Growth applies at once, during the free period", async () => {
    const user = await signUp("growth");
    const campaign = await createCampaign(user.id, { ...campaignInput("Trial"), dailyDiscoverLimit: undefined });

    expect(await getBillingInfo(user.id)).toMatchObject({ state: "free", plan: "growth", planStartsAt: null, planSource: "trial" });
    expect((await getDiscoveryQuota(user.id, campaign.id)).limit).toBe(30);
  });

  it("sign-up: rejects an invalid or unsold plan and creates nobody", async () => {
    const before = await prisma.user.count();
    await expect(signUp("gold")).rejects.toThrow("Choose a plan from the list.");
    delete process.env.STRIPE_PRICE_ID_GROWTH;
    await expect(signUp("growth")).rejects.toThrow("isn't available");
    expect(await prisma.user.count()).toBe(before);
  });

  it("sign-up: ignores the plan when sign-ups aren't billed", async () => {
    process.env.BILLING_ENFORCED = "false";
    expect(await getUserPlan((await signUp("growth")).id)).toBe("starter");
    process.env.BILLING_ENFORCED = "true";
    delete process.env.STRIPE_SECRET_KEY;
    expect(await getUserPlan((await signUp("growth")).id)).toBe("starter");
  });

  it("switches plan in the free period from the next day, keeping the end date", async () => {
    const end = soon();
    const user = await createUser("switch", { billing: { freePeriodEndsAt: end } });
    const now = new Date();

    const info = await switchTrialPlan(user.id, "growth", now);

    expect(info).toMatchObject({ plan: "starter", chosenPlan: "growth", planStartsAt: nextUtcMidnight(now).toISOString() });
    expect(await getUserPlan(user.id, nextUtcMidnight(now))).toBe("growth");
    expect((await row(user.id)).freePeriodEndsAt).toEqual(end);
    // Back again the same day: nothing ever changes for them.
    expect(await switchTrialPlan(user.id, "starter", now)).toMatchObject({ plan: "starter", planStartsAt: null });
    expect(calls).toHaveLength(0);
  });

  it("refuses to switch when paid, on hold or exempt", async () => {
    const paid = await createUser("switch-paid", { billing: { plan: "starter", subscriptionStatus: "active" } });
    const trialing = await createUser("switch-card", { billing: { freePeriodEndsAt: soon(), subscriptionStatus: "trialing" } });
    const held = await createUser("switch-held", { billing: { freePeriodEndsAt: past() } });
    const exempt = await createUser("switch-exempt");
    for (const user of [paid, trialing, held, exempt]) {
      await expect(switchTrialPlan(user.id, "growth")).rejects.toMatchObject({ status: 409, code: "plan_change_not_allowed" });
      expect(await getUserPlan(user.id, new Date(Date.now() + DAY_MS))).toBe("starter");
    }
    await expect(switchTrialPlan(held.id, "gold")).rejects.toMatchObject({ status: 400 });
  });

  it("Checkout charges the chosen plan's price and doesn't change the plan", async () => {
    const held = await createUser("checkout", { billing: { plan: "starter", freePeriodEndsAt: past() } });

    await createCheckoutSession(held.id, "growth");

    expect(calls[0].params.get("line_items[0][price]")).toBe("price_growth");
    expect(calls[0].params.has("subscription_data[trial_end]")).toBe(false);
    expect((await row(held.id)).plan).toBe("starter");
    expect(await getUserBillingState(held.id)).toBe("on_hold");
  });

  it("Checkout without a plan on sale is a 400, with no Stripe call", async () => {
    const held = await createUser("checkout-bad", { billing: { freePeriodEndsAt: past() } });
    await expect(createCheckoutSession(held.id, undefined)).rejects.toMatchObject({ status: 400 });
    await expect(createCheckoutSession(held.id, "gold")).rejects.toMatchObject({ status: 400 });
    delete process.env.STRIPE_PRICE_ID_GROWTH;
    await expect(createCheckoutSession(held.id, "growth")).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(0);
  });

  it("paying to end a hold starts the new plan at once", async () => {
    // Switched today, then the free period ended: a pending change must not delay it.
    const user = await createUser("hold-pay", {
      billing: { plan: "starter", previousPlan: "starter", planChangedAt: new Date(), freePeriodEndsAt: past() },
    });

    await handleStripeEvent(checkoutDone(user.id, subscription("growth")));

    expect(await getBillingInfo(user.id)).toMatchObject({ state: "paid", plan: "growth", planStartsAt: null, planSource: "stripe" });
  });

  it("subscribing during the free period starts the new plan the next day", async () => {
    const end = soon();
    const user = await createUser("free-pay", { billing: { plan: "starter", freePeriodEndsAt: end } });

    await handleStripeEvent(
      checkoutDone(user.id, subscription("growth", { status: "trialing", current_period_end: Math.floor(end.getTime() / 1000) })),
    );

    expect(await getBillingInfo(user.id)).toMatchObject({ state: "paid", plan: "starter", chosenPlan: "growth" });
    expect(await getUserPlan(user.id, nextUtcMidnight(new Date()))).toBe("growth");
  });

  it("follows the product, even on an old price, and logs the change", async () => {
    const sub = subscription("starter", { items: { data: [{ price: { id: "price_old_growth", product: "prod_growth" } }] } });
    const user = await createUser("product", {
      billing: { plan: "starter", subscriptionStatus: "active", stripeCustomerId: sub.customer, stripeSubscriptionId: sub.id },
    });

    await handleStripeEvent(event("customer.subscription.updated", sub));

    expect((await row(user.id)).plan).toBe("growth");
    expect((await prisma.billingEvent.findFirstOrThrow({ where: { userId: user.id, type: "plan_changed" } })).data).toEqual({
      oldPlan: "starter",
      newPlan: "growth",
      source: "stripe",
    });
  });

  it("uses what Stripe has now, not a late event's copy", async () => {
    const sub = subscription("growth");
    const user = await createUser("late", {
      billing: { plan: "growth", subscriptionStatus: "active", stripeCustomerId: sub.customer, stripeSubscriptionId: sub.id },
    });

    await handleStripeEvent(
      event("customer.subscription.updated", { ...sub, status: "past_due", items: { data: [{ price: PRICES.price_starter }] } }),
    );

    expect(await row(user.id)).toMatchObject({ plan: "growth", subscriptionStatus: "active" });
  });

  it("keeps the plan and logs an error for an unknown product", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const user = await createUser("unknown", { billing: { plan: "growth", freePeriodEndsAt: past() } });

    expect(await handleStripeEvent(checkoutDone(user.id, subscription("mystery")))).toEqual({ applied: true });

    expect(await getBillingInfo(user.id)).toMatchObject({ state: "paid", plan: "growth" });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("unknown product (prod_mystery)"));
  });

  it("fails the webhook when prices can't be read, then applies the retry", async () => {
    const user = await createUser("prices-down", { billing: { freePeriodEndsAt: past() } });
    const sub = subscription("growth", { items: { data: [{ price: { id: "price_old", product: "prod_growth" } }] } });
    const done = checkoutDone(user.id, sub);

    pricesDown = true;
    await expect(handleStripeEvent(done)).rejects.toThrow();
    expect(await getUserBillingState(user.id)).toBe("on_hold");

    pricesDown = false;
    expect(await handleStripeEvent(done)).toEqual({ applied: true });
    expect(await getUserPlan(user.id)).toBe("growth");
  });

  it("ignores the plan of a subscription whose first payment hasn't gone through", async () => {
    const sub = subscription("growth", { status: "incomplete" });
    const user = await createUser("incomplete", {
      billing: { plan: "starter", freePeriodEndsAt: past(), stripeCustomerId: sub.customer },
    });

    await handleStripeEvent(event("customer.subscription.created", sub));

    expect((await row(user.id)).plan).toBe("starter");
    expect(await getUserBillingState(user.id)).toBe("on_hold");
  });

  it("keeps the last plan when a subscription ends", async () => {
    const sub = subscription("growth");
    const user = await createUser("ended", {
      billing: {
        plan: "growth",
        subscriptionStatus: "active",
        stripeCustomerId: sub.customer,
        stripeSubscriptionId: sub.id,
        freePeriodEndsAt: past(),
      },
    });

    await handleStripeEvent(event("customer.subscription.deleted", sub));

    expect(await getBillingInfo(user.id)).toMatchObject({ state: "on_hold", ownPlan: "growth", hadSubscription: true });
  });

  it("never touches an admin's setting", async () => {
    const user = await createUser("override", { billing: { planOverride: "growth", freePeriodEndsAt: past() } });

    await handleStripeEvent(checkoutDone(user.id, subscription("starter")));

    expect(await row(user.id)).toMatchObject({ plan: "starter", planOverride: "growth" });
    expect(await getUserPlan(user.id)).toBe("growth");
  });

  it("applies simultaneous deliveries consistently", async () => {
    const user = await createUser("race", { billing: { plan: "starter", freePeriodEndsAt: past() } });
    const sub = subscription("growth");
    await prisma.userBilling.update({ where: { userId: user.id }, data: { stripeCustomerId: sub.customer } });

    await Promise.all([
      handleStripeEvent(checkoutDone(user.id, sub)),
      handleStripeEvent(event("customer.subscription.created", sub)),
      handleStripeEvent(event("customer.subscription.updated", sub)),
    ]);

    expect(await getBillingInfo(user.id)).toMatchObject({ state: "paid", plan: "growth", planStartsAt: null });
    expect(await prisma.billingEvent.count({ where: { userId: user.id, type: "plan_changed" } })).toBe(1);
  });
});
