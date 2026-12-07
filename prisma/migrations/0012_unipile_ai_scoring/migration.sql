-- Unipile discovery with AI fit scoring: per-campaign minimum score, search cursor,
-- and accounting tables for every AI evaluation and AI call.
-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "discoveryCursor" TEXT,
ADD COLUMN     "minMatchScore" INTEGER NOT NULL DEFAULT 50;

-- CreateTable
CREATE TABLE "AiScoringBatch" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "discoveryRunId" TEXT,
    "aiProvider" TEXT NOT NULL,
    "aiModel" TEXT NOT NULL,
    "candidateCount" INTEGER NOT NULL,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "latencyMs" INTEGER,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiScoringBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProspectEvaluation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "discoveryRunId" TEXT,
    "batchId" TEXT,
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "linkedinUrl" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "headline" TEXT,
    "jobTitle" TEXT,
    "company" TEXT,
    "location" TEXT,
    "rawProfile" JSONB NOT NULL,
    "score" INTEGER NOT NULL,
    "reasons" JSONB NOT NULL,
    "minScoreAtEval" INTEGER NOT NULL,
    "decision" TEXT NOT NULL,
    "prospectId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProspectEvaluation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiScoringBatch_campaignId_createdAt_idx" ON "AiScoringBatch"("campaignId", "createdAt");

-- CreateIndex
CREATE INDEX "AiScoringBatch_userId_createdAt_idx" ON "AiScoringBatch"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ProspectEvaluation_campaignId_decision_score_idx" ON "ProspectEvaluation"("campaignId", "decision", "score");

-- CreateIndex
CREATE INDEX "ProspectEvaluation_userId_createdAt_idx" ON "ProspectEvaluation"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProspectEvaluation_campaignId_externalId_key" ON "ProspectEvaluation"("campaignId", "externalId");

-- AddForeignKey
ALTER TABLE "AiScoringBatch" ADD CONSTRAINT "AiScoringBatch_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiScoringBatch" ADD CONSTRAINT "AiScoringBatch_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiScoringBatch" ADD CONSTRAINT "AiScoringBatch_discoveryRunId_fkey" FOREIGN KEY ("discoveryRunId") REFERENCES "DiscoveryRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProspectEvaluation" ADD CONSTRAINT "ProspectEvaluation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProspectEvaluation" ADD CONSTRAINT "ProspectEvaluation_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProspectEvaluation" ADD CONSTRAINT "ProspectEvaluation_discoveryRunId_fkey" FOREIGN KEY ("discoveryRunId") REFERENCES "DiscoveryRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProspectEvaluation" ADD CONSTRAINT "ProspectEvaluation_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "AiScoringBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProspectEvaluation" ADD CONSTRAINT "ProspectEvaluation_prospectId_fkey" FOREIGN KEY ("prospectId") REFERENCES "Prospect"("id") ON DELETE SET NULL ON UPDATE CASCADE;
