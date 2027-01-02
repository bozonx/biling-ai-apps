CREATE TYPE "HoldFundingSource" AS ENUM ('plan', 'pack');

ALTER TABLE "CreditHold"
ADD COLUMN "fundingSource" "HoldFundingSource",
ADD COLUMN "allowPurchasedCredits" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "PlanVersion" ADD COLUMN "continuousCreditGrants" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Subscription" ADD COLUMN "creditGrantAnchor" TIMESTAMPTZ(3);
