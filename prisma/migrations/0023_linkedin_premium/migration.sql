-- Spec 011, FLA-1: whether a user has a paid LinkedIn account. Set by an admin;
-- everyone, existing users included, is Premium until then.
ALTER TABLE "User" ADD COLUMN "linkedinPremium" BOOLEAN NOT NULL DEFAULT true;
