-- Spec 012: the AI's Interested and Needs your reply tags for inbox threads,
-- kept apart from LeadReplyStatus so the AI never overwrites the user's choice.
-- CreateTable
CREATE TABLE "InboxThreadClassification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "linkedinProviderId" TEXT NOT NULL,
    "interested" BOOLEAN NOT NULL DEFAULT false,
    "needsReply" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT NOT NULL DEFAULT '',
    "classifiedMessageId" TEXT,
    "classifiedAt" TIMESTAMP(3),
    "model" TEXT,
    "interestDismissedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InboxThreadClassification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InboxThreadClassification_userId_linkedinProviderId_key" ON "InboxThreadClassification"("userId", "linkedinProviderId");

-- AddForeignKey
ALTER TABLE "InboxThreadClassification" ADD CONSTRAINT "InboxThreadClassification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

