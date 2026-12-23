/** Spec 010, part 1: plan limits, when a plan change starts, and the admin setting. */
import { afterAll, describe, expect, it } from "vitest";
import { PLANS, PLAN_IDS } from "@/config/plans";
import { nextUtcMidnight, utcDateOnly } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { getAdminBillingPanel, setPlanOverride } from "@/modules/billing/admin";
import {
  campaignProspectLimit,
  chosenPlan,
  chosenPlanWhere,
  effectivePlan,
  getUserPlan,
  planChangeData,
  planStartsAt,
  type PlanRow,
} from "@/modules/billing/plans";
import { getUserBillingState } from "@/modules/billing/state";
import { createCampaign, updateCampaign } from "@/modules/campaigns/service";
import { getApprovalUsage, takeApprovalSlot } from "@/modules/limits/approvals";
import { demoProspectProvider } from "@/modules/discovery/demoProvider";
import { discoverForCampaign, getDiscoveryQuota } from "@/modules/prospects/service";
import { campaignInput, createUser, createdUserIds, deleteCreatedUsers, hasDatabase } from "./support/db";

const noon = new Date("2026-12-23T12:00:00Z");
const lastMoment = new Date("2026-12-23T23:59:59.999Z");
const midnight = new Date("2026-12-24T00:00:00Z");
const row = (data: Partial<PlanRow> = {}): PlanRow => ({
  plan: null,
  planOverride: null,
  previousPlan: null,
  planChangedAt: null,
  ...data,
});

describe("plan configuration", () => {
  it.each(PLAN_IDS)("%s has usable limits", (plan) => {
    const { name, ...limits } = PLANS[plan];
    expect(name).not.toBe("");
    for (const limit of Object.values(limits)) {
      expect(Number.isInteger(limit) && limit >= 1).toBe(true);
    }
    expect(limits.connectionRequestsPerUserPerWeek).toBeGreaterThanOrEqual(limits.connectionRequestsPerUserPerDay);
    // Unipile refuses more than 50 connection requests a day by default.
    expect(limits.connectionRequestsPerUserPerDay).toBeLessThanOrEqual(50);
  });
});

describe("which plan applies", () => {
  it("is the admin's choice, then the user's, then Starter", () => {
    expect(chosenPlan(null)).toBe("starter");
    expect(chosenPlan(row({ plan: "growth" }))).toBe("growth");
    expect(chosenPlan(row({ plan: "growth", planOverride: "starter" }))).toBe("starter");
    expect(chosenPlan(row({ plan: "nonsense" }))).toBe("starter");
  });

  it.each([
    ["starter", "growth"],
    ["growth", "starter"],
  ] as const)("starts a change from %s to %s at the next 00:00 UTC", (from, to) => {
    const before = row({ plan: from });
    const after = { ...before, ...planChangeData(before, { plan: to }, noon) };

    expect(effectivePlan(after, noon)).toBe(from);
    expect(effectivePlan(after, lastMoment)).toBe(from);
    expect(planStartsAt(after, noon)).toEqual(midnight);
    expect(effectivePlan(after, midnight)).toBe(to);
    expect(planStartsAt(after, midnight)).toBeNull();
  });

  it("keeps the plan from the start of the day through two changes", () => {
    const first = { ...row(), ...planChangeData(null, { planOverride: "growth" }, noon) };
    const second = { ...first, ...planChangeData(first, { planOverride: "starter", plan: "growth" }, lastMoment) };
    const third = { ...second, ...planChangeData(second, { planOverride: null }, lastMoment) };

    expect(effectivePlan(third, lastMoment)).toBe("starter");
    expect(effectivePlan(third, midnight)).toBe("growth");
  });

  it("records no change when the plan stays the same", () => {
    expect(planChangeData(row({ plan: "growth" }), { planOverride: "growth" }, noon)).toEqual({ planOverride: "growth" });
  });

  it("uses a campaign's own cap only when it is lower", () => {
    expect(campaignProspectLimit(null, PLANS.growth)).toBe(30);
    expect(campaignProspectLimit(5, PLANS.growth)).toBe(5);
    expect(campaignProspectLimit(20, PLANS.starter)).toBe(15);
  });
});

describe.skipIf(!hasDatabase)("plans in the database", () => {
  afterAll(deleteCreatedUsers);

  it("gives Starter to a user with no billing row", async () => {
    const user = await createUser("plan-none");

    expect(await getUserPlan(user.id)).toBe("starter");
    expect((await getApprovalUsage(user.id)).limit).toBe(15);
  });

  it("allows 30 approvals on Growth, and exactly 30 under a race", async () => {
    const user = await createUser("plan-growth", { billing: { plan: "growth" } });
    await prisma.approvalUsage.create({ data: { userId: user.id, day: utcDateOnly(), count: 15 } });

    const taken = await Promise.all(Array.from({ length: 20 }, () => takeApprovalSlot(user.id)));

    expect(taken.filter(Boolean)).toHaveLength(15);
    expect(await getApprovalUsage(user.id)).toMatchObject({ limit: 30, used: 30, remaining: 0 });
  });

  it("limits each campaign by the owner's plan, and by its own cap", async () => {
    const starter = await createUser("plan-campaign-starter");
    const growth = await createUser("plan-campaign-growth", { billing: { plan: "growth" } });
    const input = { ...campaignInput("Plan"), dailyDiscoverLimit: undefined };

    const onStarter = await createCampaign(starter.id, input);
    const [first, second] = [await createCampaign(growth.id, input), await createCampaign(growth.id, input)];
    const capped = await createCampaign(growth.id, { ...input, dailyDiscoverLimit: 5 });

    expect((await getDiscoveryQuota(starter.id, onStarter.id)).limit).toBe(15);
    expect((await getDiscoveryQuota(growth.id, first.id)).limit).toBe(30);
    expect((await getDiscoveryQuota(growth.id, second.id)).limit).toBe(30);
    expect((await getDiscoveryQuota(growth.id, capped.id)).limit).toBe(5);

    // The form doesn't send the cap, so saving it must not clear one.
    await updateCampaign(growth.id, capped.id, input);
    expect((await getDiscoveryQuota(growth.id, capped.id)).limit).toBe(5);
    await updateCampaign(growth.id, capped.id, { ...input, dailyDiscoverLimit: null });
    expect((await getDiscoveryQuota(growth.id, capped.id)).limit).toBe(30);
  });

  it("discovers past 15 on Growth, but not on Starter", async () => {
    const growth = await createUser("plan-discover-growth", { billing: { plan: "growth" } });
    const starter = await createUser("plan-discover-starter");
    // Found 15 already: Starter is done for the day, Growth has 15 left.
    const seeded = async (userId: string) => {
      const campaign = await createCampaign(userId, { ...campaignInput("Seeded"), dailyDiscoverLimit: undefined });
      await prisma.discoveryRun.create({
        data: { campaignId: campaign.id, runDate: utcDateOnly(), discoveredCount: 15, status: "completed" },
      });
      return discoverForCampaign(userId, campaign.id, demoProspectProvider);
    };

    const onGrowth = await seeded(growth.id);
    const onStarter = await seeded(starter.id);

    expect(onGrowth).toMatchObject({ dailyLimit: 30, quotaReached: false });
    expect(onGrowth.added).toBeGreaterThan(0);
    expect(onGrowth.usedToday).toBeLessThanOrEqual(30);
    expect(onStarter).toMatchObject({ dailyLimit: 15, quotaReached: true, added: 0 });
  });

  it("lets an admin set a plan, from the next day, and logs it", async () => {
    const admin = await createUser("plan-admin");
    const user = await createUser("plan-target");
    const now = new Date();

    const result = await setPlanOverride(admin.id, user.id, { plan: "growth", note: " Beta user " }, now);

    expect(result).toMatchObject({ plan: "starter", chosen: "growth", source: "admin" });
    expect(result.startsAt).toBe(nextUtcMidnight(now).toISOString());
    expect((await getApprovalUsage(user.id, now)).limit).toBe(15);
    expect((await getApprovalUsage(user.id, nextUtcMidnight(now))).limit).toBe(30);
    const events = await prisma.billingEvent.findMany({ where: { userId: user.id, type: "plan_changed" } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorUserId: admin.id,
      note: "Beta user",
      data: { oldPlan: "starter", newPlan: "growth", override: "growth" },
    });

    await setPlanOverride(admin.id, user.id, { plan: "growth" }, now);
    expect(await prisma.billingEvent.count({ where: { userId: user.id } })).toBe(1);
  });

  it("goes back to the Stripe plan, and shows when it differs from what they pay for", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_fake";
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_fake";
    process.env.STRIPE_PRICE_ID = "price_fake";
    try {
      const admin = await createUser("plan-admin-2");
      const payer = await createUser("plan-payer", {
        billing: { plan: "starter", subscriptionStatus: "active", stripeSubscriptionId: `sub_plan_${Date.now()}` },
      });
      const now = new Date();
      const tomorrow = nextUtcMidnight(now);

      expect((await getAdminBillingPanel(payer.id)).plan).toMatchObject({ source: "stripe", paysFor: null });
      await setPlanOverride(admin.id, payer.id, { plan: "growth" }, now);
      expect((await getAdminBillingPanel(payer.id, tomorrow)).plan).toMatchObject({
        effective: "growth",
        source: "admin",
        paysFor: "starter",
      });
      await setPlanOverride(admin.id, payer.id, { plan: null }, tomorrow);
      expect(await getUserPlan(payer.id, tomorrow)).toBe("growth");
      expect(await getUserPlan(payer.id, nextUtcMidnight(tomorrow))).toBe("starter");
    } finally {
      delete process.env.STRIPE_SECRET_KEY;
      delete process.env.STRIPE_WEBHOOK_SECRET;
      delete process.env.STRIPE_PRICE_ID;
    }
  });

  it("never lifts a hold", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_fake";
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_fake";
    process.env.STRIPE_PRICE_ID = "price_fake";
    try {
      const held = await createUser("plan-held", {
        billing: { planOverride: "growth", freePeriodEndsAt: new Date(Date.now() - 1000) },
      });
      expect(await getUserBillingState(held.id)).toBe("on_hold");
    } finally {
      delete process.env.STRIPE_SECRET_KEY;
      delete process.env.STRIPE_WEBHOOK_SECRET;
      delete process.env.STRIPE_PRICE_ID;
    }
  });

  it("rejects a bad plan, a missing plan and an unknown user", async () => {
    const user = await createUser("plan-bad");

    await expect(setPlanOverride(user.id, user.id, { plan: "gold" })).rejects.toMatchObject({ status: 400 });
    await expect(setPlanOverride(user.id, user.id, {})).rejects.toMatchObject({ status: 400 });
    await expect(setPlanOverride(user.id, "missing", { plan: "growth" })).rejects.toMatchObject({ status: 404 });
  });

  it("filters the admin list by chosen plan", async () => {
    const none = await createUser("filter-none");
    const empty = await createUser("filter-empty", { billing: { freePeriodEndsAt: null } });
    const chosen = await createUser("filter-growth", { billing: { plan: "growth" } });
    const overridden = await createUser("filter-override", { billing: { plan: "growth", planOverride: "starter" } });
    const ids = [none.id, empty.id, chosen.id, overridden.id];
    expect(createdUserIds).toEqual(expect.arrayContaining(ids));
    const find = async (plan: "starter" | "growth") =>
      (await prisma.user.findMany({ where: { AND: [{ id: { in: ids } }, chosenPlanWhere(plan)] }, select: { id: true } }))
        .map((u) => u.id)
        .sort();

    expect(await find("growth")).toEqual([chosen.id]);
    expect(await find("starter")).toEqual([none.id, empty.id, overridden.id].sort());
  });
});
