-- Spec 010, part 3: connection request limits, waiting list and background sends.

ALTER TABLE "OutreachMessage"
  ADD COLUMN "sendQueuedAt" TIMESTAMP(3),
  ADD COLUMN "sendStartedAt" TIMESTAMP(3),
  ADD COLUMN "sendAfter" TIMESTAMP(3),
  ADD COLUMN "sendWaitReason" TEXT;

CREATE INDEX "OutreachMessage_sendWaitReason_idx" ON "OutreachMessage"("sendWaitReason");

CREATE TABLE "InvitationUsage" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "blockedUntil" TIMESTAMP(3),
    "refusedSince" TIMESTAMP(3),
    "nextTurnAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InvitationUsage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "InvitationUsage_accountId_day_key" ON "InvitationUsage"("accountId", "day");

-- Count the connection requests of the last 7 UTC days, so the weekly limit is
-- right from the start. Timestamps are stored in UTC.
INSERT INTO "InvitationUsage" ("id", "accountId", "day", "count", "updatedAt")
SELECT gen_random_uuid()::text, i."externalAccountId", e."createdAt"::date, COUNT(*)::int, now()
FROM "MessageAuditEvent" e
JOIN "OutreachMessage" m ON m."id" = e."messageId"
JOIN "Campaign" c ON c."id" = m."campaignId"
JOIN "IntegrationConnection" i ON i."userId" = c."userId" AND i."provider" = 'unipile'
WHERE e."action" = 'invitation_sent'
  AND i."externalAccountId" IS NOT NULL
  AND e."createdAt"::date >= (now() AT TIME ZONE 'UTC')::date - 6
GROUP BY i."externalAccountId", e."createdAt"::date;
