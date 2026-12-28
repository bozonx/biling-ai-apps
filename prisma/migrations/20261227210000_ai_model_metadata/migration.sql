-- AlterTable
ALTER TABLE "AiModel"
  ADD COLUMN "displayName" TEXT,
  ADD COLUMN "contextWindowTokens" INTEGER,
  ADD COLUMN "maxOutputTokens" INTEGER,
  ADD COLUMN "canUseImages" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "canUseTools" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "supportsReasoning" BOOLEAN NOT NULL DEFAULT false;
