ALTER TABLE "ProductWebhookEndpoint"
  ADD COLUMN "keyVersion" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "keyHint" TEXT NOT NULL DEFAULT '****',
  ADD COLUMN "previousSecretEncrypted" TEXT,
  ADD COLUMN "previousSecretExpiresAt" TIMESTAMPTZ(3);
