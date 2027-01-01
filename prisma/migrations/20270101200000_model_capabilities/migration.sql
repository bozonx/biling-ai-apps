BEGIN;

ALTER TABLE "AiModel"
  ADD COLUMN "capabilities" JSONB NOT NULL DEFAULT '{}',
  ALTER COLUMN "kind" TYPE TEXT USING "kind"::text;

UPDATE "AiModel"
SET "capabilities" = jsonb_strip_nulls(jsonb_build_object(
  'contextWindowTokens', "contextWindowTokens",
  'maxOutputTokens', "maxOutputTokens",
  'canUseImages', "canUseImages",
  'canUseAudio', "canUseAudio",
  'canUseVideo', "canUseVideo",
  'canUsePdf', "canUsePdf",
  'canUseTools', "canUseTools",
  'supportsReasoning', "supportsReasoning",
  'supportsStructuredOutput', "supportsStructuredOutput",
  'supportsWebSearch', "supportsWebSearch",
  'supportsDiarization', "supportsDiarization"
));

UPDATE "AiModel" AS model
SET "capabilities" = model."capabilities" || jsonb_build_object('operations',
  CASE WHEN model."model" = 'search' THEN '["search"]'::jsonb ELSE '["fetch"]'::jsonb END
)
WHERE model."kind" = 'search'
  AND (
    (model."provider", model."model") IN
      (('jina','reader'), ('jina','search'), ('tavily','extract'), ('tavily','search'), ('brave','search'), ('serper','search'))
  );

ALTER TABLE "AiModel"
  DROP COLUMN "contextWindowTokens",
  DROP COLUMN "maxOutputTokens",
  DROP COLUMN "canUseImages",
  DROP COLUMN "canUseAudio",
  DROP COLUMN "canUseVideo",
  DROP COLUMN "canUsePdf",
  DROP COLUMN "canUseTools",
  DROP COLUMN "supportsReasoning",
  DROP COLUMN "supportsStructuredOutput",
  DROP COLUMN "supportsWebSearch",
  DROP COLUMN "supportsDiarization";
DROP TYPE "AiModelKind";

ALTER TABLE "CreditHold" ADD COLUMN "pricingDimensions" JSONB;
ALTER TABLE "UsageEvent" ADD COLUMN "pricingDimensions" JSONB;

COMMIT;
