-- Rename ModelRoute* to AiModel* / ProductAiModel / ModelPriceVersion / ModelPriceItem
-- Add AiModelStatus and updatedAt to AiModel
-- Update ModelPriceItem FK to ON DELETE CASCADE (safe because ModelPriceVersion_immutable blocks deleting published versions)

-- 1. Drop old triggers and check constraint that reference old table/column names
DROP TRIGGER IF EXISTS "RoutePriceItem_immutable" ON "RoutePriceItem";
DROP TRIGGER IF EXISTS "RoutePriceVersion_immutable" ON "RoutePriceVersion";
DROP FUNCTION IF EXISTS billing_price_item_immutable();
ALTER TABLE "CreditHold" DROP CONSTRAINT IF EXISTS "CreditHold_price_ck";

-- 2. Rename enum and create AiModelStatus
ALTER TYPE "ModelRouteKind" RENAME TO "AiModelKind";
CREATE TYPE "AiModelStatus" AS ENUM ('active', 'deprecated', 'disabled');

-- 3. Rename tables
ALTER TABLE "ModelRoute" RENAME TO "AiModel";
ALTER TABLE "ProductModelRoute" RENAME TO "ProductAiModel";
ALTER TABLE "RoutePriceVersion" RENAME TO "ModelPriceVersion";
ALTER TABLE "RoutePriceItem" RENAME TO "ModelPriceItem";

-- 4. Add status and updatedAt to AiModel
ALTER TABLE "AiModel"
  ADD COLUMN "status" "AiModelStatus" NOT NULL DEFAULT 'active',
  ADD COLUMN "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- 5. Rename columns
ALTER TABLE "ProductFeature" RENAME COLUMN "defaultRouteId" TO "defaultModelId";
ALTER TABLE "CreditHold" RENAME COLUMN "routeId" TO "modelId";
ALTER TABLE "CreditHold" RENAME COLUMN "routePriceVersionId" TO "modelPriceVersionId";
ALTER TABLE "UsageEvent" RENAME COLUMN "routeId" TO "modelId";
ALTER TABLE "UsageEvent" RENAME COLUMN "routePriceVersionId" TO "modelPriceVersionId";
ALTER TABLE "ProductAiModel" RENAME COLUMN "routeId" TO "modelId";
ALTER TABLE "ModelPriceVersion" RENAME COLUMN "routeId" TO "modelId";

-- 6. Rename primary keys, indexes, and foreign keys to match Prisma naming conventions
ALTER INDEX "ModelRoute_pkey" RENAME TO "AiModel_pkey";
ALTER INDEX "ModelRoute_provider_model_variant_key" RENAME TO "AiModel_provider_model_variant_key";
ALTER INDEX "ProductModelRoute_pkey" RENAME TO "ProductAiModel_pkey";
ALTER INDEX "RoutePriceVersion_pkey" RENAME TO "ModelPriceVersion_pkey";
ALTER INDEX "RoutePriceVersion_routeId_version_key" RENAME TO "ModelPriceVersion_modelId_version_key";
ALTER INDEX "RoutePriceVersion_routeId_effectiveFrom_idx" RENAME TO "ModelPriceVersion_modelId_effectiveFrom_idx";
ALTER INDEX "RoutePriceItem_pkey" RENAME TO "ModelPriceItem_pkey";
ALTER INDEX "RoutePriceItem_priceVersionId_meter_idx" RENAME TO "ModelPriceItem_priceVersionId_meter_idx";

ALTER TABLE "ProductFeature" RENAME CONSTRAINT "ProductFeature_defaultRouteId_fkey" TO "ProductFeature_defaultModelId_fkey";
ALTER TABLE "CreditHold" RENAME CONSTRAINT "CreditHold_routeId_fkey" TO "CreditHold_modelId_fkey";
ALTER TABLE "CreditHold" RENAME CONSTRAINT "CreditHold_routePriceVersionId_fkey" TO "CreditHold_modelPriceVersionId_fkey";
ALTER TABLE "ProductAiModel" RENAME CONSTRAINT "ProductModelRoute_productId_fkey" TO "ProductAiModel_productId_fkey";
ALTER TABLE "ProductAiModel" RENAME CONSTRAINT "ProductModelRoute_routeId_fkey" TO "ProductAiModel_modelId_fkey";
ALTER TABLE "ModelPriceVersion" RENAME CONSTRAINT "RoutePriceVersion_routeId_fkey" TO "ModelPriceVersion_modelId_fkey";

ALTER TABLE "ModelPriceItem" DROP CONSTRAINT "RoutePriceItem_priceVersionId_fkey";
ALTER TABLE "ModelPriceItem"
  ADD CONSTRAINT "ModelPriceItem_priceVersionId_fkey"
  FOREIGN KEY ("priceVersionId") REFERENCES "ModelPriceVersion"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- 7. Recreate CHECK constraint and immutability triggers
ALTER TABLE "CreditHold" ADD CONSTRAINT "CreditHold_price_ck"
  CHECK ("modelPriceVersionId" IS NULL OR "featurePriceId" IS NULL);

CREATE TRIGGER "ModelPriceVersion_immutable" BEFORE UPDATE OR DELETE ON "ModelPriceVersion"
  FOR EACH ROW EXECUTE FUNCTION billing_immutable_after_publish();

CREATE FUNCTION billing_price_item_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP <> 'INSERT' AND EXISTS (SELECT 1 FROM "ModelPriceVersion"
        WHERE "id" = OLD."priceVersionId" AND "publishedAt" IS NOT NULL))
     OR (TG_OP <> 'DELETE' AND EXISTS (SELECT 1 FROM "ModelPriceVersion"
        WHERE "id" = NEW."priceVersionId" AND "publishedAt" IS NOT NULL)) THEN
    RAISE EXCEPTION 'ModelPriceVersion is published; items are immutable'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "ModelPriceItem_immutable" BEFORE INSERT OR UPDATE OR DELETE ON "ModelPriceItem"
  FOR EACH ROW EXECUTE FUNCTION billing_price_item_immutable();
