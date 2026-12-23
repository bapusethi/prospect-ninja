-- CreateTable
CREATE TABLE "InboxThreadCampaign" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "linkedinProviderId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InboxThreadCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InboxThreadCampaign_campaignId_idx" ON "InboxThreadCampaign"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "InboxThreadCampaign_userId_linkedinProviderId_key" ON "InboxThreadCampaign"("userId", "linkedinProviderId");

-- AddForeignKey
ALTER TABLE "InboxThreadCampaign" ADD CONSTRAINT "InboxThreadCampaign_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboxThreadCampaign" ADD CONSTRAINT "InboxThreadCampaign_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
