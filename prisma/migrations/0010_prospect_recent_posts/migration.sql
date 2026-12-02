-- AlterTable
ALTER TABLE "Prospect" ADD COLUMN "recentPosts" JSONB,
ADD COLUMN "recentPostsFetchedAt" TIMESTAMP(3);
