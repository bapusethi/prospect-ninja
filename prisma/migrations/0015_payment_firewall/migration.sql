-- Spec 006: payment firewall (7-day free period).

-- A user's free period and Stripe subscription, one row per user.
CREATE TABLE "UserBilling" (
    "userId" TEXT NOT NULL,
    "freePeriodEndsAt" TIMESTAMP(3),
    "stripeCustomerId" TEXT,
    "stripeSubscriptionId" TEXT,
    "subscriptionStatus" TEXT,
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "currentPeriodEnd" TIMESTAMP(3),
    "pastDueSince" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserBilling_pkey" PRIMARY KEY ("userId")
);

CREATE UNIQUE INDEX "UserBilling_stripeCustomerId_key" ON "UserBilling"("stripeCustomerId");
CREATE UNIQUE INDEX "UserBilling_stripeSubscriptionId_key" ON "UserBilling"("stripeSubscriptionId");
CREATE INDEX "UserBilling_freePeriodEndsAt_idx" ON "UserBilling"("freePeriodEndsAt");
CREATE INDEX "UserBilling_subscriptionStatus_idx" ON "UserBilling"("subscriptionStatus");

ALTER TABLE "UserBilling" ADD CONSTRAINT "UserBilling_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Billing history: admin changes, emails sent, processed Stripe events.
CREATE TABLE "BillingEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "actorUserId" TEXT,
    "oldEndsAt" TIMESTAMP(3),
    "newEndsAt" TIMESTAMP(3),
    "note" TEXT,
    "externalId" TEXT,
    "data" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillingEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BillingEvent_externalId_key" ON "BillingEvent"("externalId");
CREATE INDEX "BillingEvent_userId_type_createdAt_idx" ON "BillingEvent"("userId", "type", "createdAt");

ALTER TABLE "BillingEvent" ADD CONSTRAINT "BillingEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
