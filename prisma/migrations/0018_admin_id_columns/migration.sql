-- next-admin needs a single "id" primary key to list and open rows. Give the
-- search budget and filter cache tables one; the old composite keys become
-- unique constraints (same Prisma names, so code is unchanged). Existing rows
-- get a random id.

-- LinkedinSearchParameter
ALTER TABLE "LinkedinSearchParameter" ADD COLUMN "id" TEXT;
UPDATE "LinkedinSearchParameter" SET "id" = gen_random_uuid()::text WHERE "id" IS NULL;
ALTER TABLE "LinkedinSearchParameter" ALTER COLUMN "id" SET NOT NULL;
ALTER TABLE "LinkedinSearchParameter" DROP CONSTRAINT "LinkedinSearchParameter_pkey";
ALTER TABLE "LinkedinSearchParameter" ADD CONSTRAINT "LinkedinSearchParameter_pkey" PRIMARY KEY ("id");
CREATE UNIQUE INDEX "LinkedinSearchParameter_type_text_key" ON "LinkedinSearchParameter"("type", "text");

-- UnipileSearchUsage
ALTER TABLE "UnipileSearchUsage" ADD COLUMN "id" TEXT;
UPDATE "UnipileSearchUsage" SET "id" = gen_random_uuid()::text WHERE "id" IS NULL;
ALTER TABLE "UnipileSearchUsage" ALTER COLUMN "id" SET NOT NULL;
ALTER TABLE "UnipileSearchUsage" DROP CONSTRAINT "UnipileSearchUsage_pkey";
ALTER TABLE "UnipileSearchUsage" ADD CONSTRAINT "UnipileSearchUsage_pkey" PRIMARY KEY ("id");
CREATE UNIQUE INDEX "UnipileSearchUsage_accountId_day_key" ON "UnipileSearchUsage"("accountId", "day");
