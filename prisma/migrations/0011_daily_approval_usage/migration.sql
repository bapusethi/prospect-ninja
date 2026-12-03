-- Spec 001 (DAL-1): campaign-message approvals per user per UTC day.
-- CreateTable
CREATE TABLE "ApprovalUsage" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApprovalUsage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ApprovalUsage_userId_day_key" ON "ApprovalUsage"("userId", "day");

-- AddForeignKey
ALTER TABLE "ApprovalUsage" ADD CONSTRAINT "ApprovalUsage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
