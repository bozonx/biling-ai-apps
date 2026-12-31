-- AlterTable
ALTER TABLE "AiModel"
  ADD COLUMN "canUseAudio" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "canUseVideo" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "canUsePdf" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "supportsStructuredOutput" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "supportsWebSearch" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "supportsDiarization" BOOLEAN NOT NULL DEFAULT false;
