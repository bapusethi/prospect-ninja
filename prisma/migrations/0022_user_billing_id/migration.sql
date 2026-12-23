-- Give UserBilling its own "id" key; "userId" stays, unique, so there is still
-- at most one row per user. The admin pages need an "id" key: they can't use a
-- key that is also the link to another table.

-- Fill "id" for existing rows before it becomes required. New rows get a cuid
-- from Prisma, so the column keeps no database default.
ALTER TABLE "UserBilling" ADD COLUMN "id" TEXT;
UPDATE "UserBilling" SET "id" = gen_random_uuid()::text;
ALTER TABLE "UserBilling" ALTER COLUMN "id" SET NOT NULL;

-- Keep one row per user while the key moves from "userId" to "id".
CREATE UNIQUE INDEX "UserBilling_userId_key" ON "UserBilling"("userId");

ALTER TABLE "UserBilling" DROP CONSTRAINT "UserBilling_pkey",
ADD CONSTRAINT "UserBilling_pkey" PRIMARY KEY ("id");
