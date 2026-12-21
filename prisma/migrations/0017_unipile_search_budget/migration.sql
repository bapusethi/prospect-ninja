-- Daily LinkedIn search budget per Unipile account, and a shared cache of
-- LinkedIn search filter ids so passes don't spend requests re-resolving them.
-- CreateTable
CREATE TABLE "LinkedinSearchParameter" (
    "type" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "value" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LinkedinSearchParameter_pkey" PRIMARY KEY ("type","text")
);

-- CreateTable
CREATE TABLE "UnipileSearchUsage" (
    "accountId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UnipileSearchUsage_pkey" PRIMARY KEY ("accountId","day")
);
