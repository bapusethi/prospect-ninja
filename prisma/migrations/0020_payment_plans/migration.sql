-- Spec 010: Starter and Growth plans.

ALTER TABLE "UserBilling" ADD COLUMN "plan" TEXT;
ALTER TABLE "UserBilling" ADD COLUMN "planOverride" TEXT;
ALTER TABLE "UserBilling" ADD COLUMN "previousPlan" TEXT;
ALTER TABLE "UserBilling" ADD COLUMN "planChangedAt" TIMESTAMP(3);

-- Existing subscribers bought the only plan there was.
UPDATE "UserBilling" SET "plan" = 'starter' WHERE "stripeSubscriptionId" IS NOT NULL;

-- A campaign's limit now comes from its owner's plan. 15 was the maximum and
-- what the form always saved, so it means "no cap of its own".
ALTER TABLE "Campaign" ALTER COLUMN "dailyDiscoverLimit" DROP NOT NULL;
ALTER TABLE "Campaign" ALTER COLUMN "dailyDiscoverLimit" DROP DEFAULT;
UPDATE "Campaign" SET "dailyDiscoverLimit" = NULL WHERE "dailyDiscoverLimit" >= 15;
