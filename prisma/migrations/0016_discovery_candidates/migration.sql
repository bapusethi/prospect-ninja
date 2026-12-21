-- Discovery in passes: every search result is saved as a DiscoveryCandidate before
-- exclusions, post checks and AI scoring, and each run records its passes and why it stopped.
-- AlterTable
ALTER TABLE "DiscoveryRun" ADD COLUMN     "passes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "stopReason" TEXT;

-- CreateTable
CREATE TABLE "DiscoveryCandidate" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "discoveryRunId" TEXT,
    "pass" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "linkedinUrl" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "rawProfile" JSONB NOT NULL,
    "postsCheckedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'pending',
    "evaluationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DiscoveryCandidate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DiscoveryCandidate_evaluationId_key" ON "DiscoveryCandidate"("evaluationId");

-- CreateIndex
CREATE INDEX "DiscoveryCandidate_campaignId_status_idx" ON "DiscoveryCandidate"("campaignId", "status");

-- CreateIndex
CREATE INDEX "DiscoveryCandidate_discoveryRunId_idx" ON "DiscoveryCandidate"("discoveryRunId");

-- CreateIndex
CREATE UNIQUE INDEX "DiscoveryCandidate_campaignId_externalId_key" ON "DiscoveryCandidate"("campaignId", "externalId");

-- AddForeignKey
ALTER TABLE "DiscoveryCandidate" ADD CONSTRAINT "DiscoveryCandidate_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscoveryCandidate" ADD CONSTRAINT "DiscoveryCandidate_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscoveryCandidate" ADD CONSTRAINT "DiscoveryCandidate_discoveryRunId_fkey" FOREIGN KEY ("discoveryRunId") REFERENCES "DiscoveryRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscoveryCandidate" ADD CONSTRAINT "DiscoveryCandidate_evaluationId_fkey" FOREIGN KEY ("evaluationId") REFERENCES "ProspectEvaluation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
