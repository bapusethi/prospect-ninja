/** Spec 006: the payment firewall. Stripe is never called. */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { DAY_MS } from "@/modules/billing/config";
import { getBillingState, getUserBillingState, type BillingUser } from "@/modules/billing/state";
import { signStripePayload, verifyStripeSignature } from "@/modules/billing/stripe";
import { createUser, deleteCreatedUsers, hasDatabase } from "./support/db";

const now = new Date("2026-12-22T00:00:00Z");
const daysFromNow = (days: number) => new Date(now.getTime() + days * DAY_MS);
const ctx = { active: true, graceDays: 30 };
const base: BillingUser = {
  email: "someone@example.com",
  freePeriodEndsAt: daysFromNow(3),
  subscriptionStatus: null,
  pastDueSince: null,
};

describe("billing state", () => {
  it("makes everyone exempt when Stripe isn't configured", () => {
    expect(getBillingState(base, now, { ...ctx, active: false })).toBe("exempt");
  });

  it("is free during the free period, then on hold", () => {
    expect(getBillingState(base, now, ctx)).toBe("free");
    expect(getBillingState({ ...base, freePeriodEndsAt: daysFromNow(-1) }, now, ctx)).toBe("on_hold");
  });

  it("is exempt for users without a free period end date", () => {
    expect(getBillingState({ ...base, freePeriodEndsAt: null }, now, ctx)).toBe("exempt");
  });

  it("is paid with an active subscription, and for 30 days after a failed charge", () => {
    const expired = { ...base, freePeriodEndsAt: daysFromNow(-90) };
    expect(getBillingState({ ...expired, subscriptionStatus: "active" }, now, ctx)).toBe("paid");
    expect(getBillingState({ ...expired, subscriptionStatus: "past_due", pastDueSince: daysFromNow(-29) }, now, ctx)).toBe("paid");
    expect(getBillingState({ ...expired, subscriptionStatus: "past_due", pastDueSince: daysFromNow(-31) }, now, ctx)).toBe(
      "on_hold",
    );
  });
});

describe("Stripe webhook signatures", () => {
  const secret = "whsec_test";
  const body = JSON.stringify({ id: "evt_1" });

  it("accepts a correctly signed payload", () => {
    expect(verifyStripeSignature(body, signStripePayload(body, secret, now), secret, now)).toBe(true);
  });

  it("rejects a wrong secret, a changed body or an old signature", () => {
    const header = signStripePayload(body, secret, now);
    expect(verifyStripeSignature(body, header, "whsec_other", now)).toBe(false);
    expect(verifyStripeSignature(`${body} `, header, secret, now)).toBe(false);
    expect(verifyStripeSignature(body, header, secret, new Date(now.getTime() + 10 * 60_000))).toBe(false);
    expect(verifyStripeSignature(body, null, secret, now)).toBe(false);
  });
});

describe.skipIf(!hasDatabase)("a user's billing state from the database", () => {
  afterEach(() => {
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.STRIPE_PRICE_ID;
  });
  afterAll(deleteCreatedUsers);

  it("is exempt without Stripe configured, even after the free period", async () => {
    const user = await createUser("billing-off", { billing: { freePeriodEndsAt: new Date(Date.now() - DAY_MS) } });

    expect(await getUserBillingState(user.id)).toBe("exempt");
  });

  it("is on hold after the free period once Stripe is configured", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_fake";
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_fake";
    process.env.STRIPE_PRICE_ID = "price_fake";
    const expired = await createUser("billing-expired", { billing: { freePeriodEndsAt: new Date(Date.now() - DAY_MS) } });
    const inFree = await createUser("billing-free", { billing: { freePeriodEndsAt: new Date(Date.now() + DAY_MS) } });

    expect(await getUserBillingState(expired.id)).toBe("on_hold");
    expect(await getUserBillingState(inFree.id)).toBe("free");
  });
});
