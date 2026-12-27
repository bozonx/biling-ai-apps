-- CreateEnum
CREATE TYPE "ProviderCredentialStatus" AS ENUM ('active', 'disabled');

-- CreateTable
CREATE TABLE "ProductProviderCredential" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "secretEncrypted" TEXT NOT NULL,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "keyHint" TEXT NOT NULL,
    "config" JSONB,
    "status" "ProviderCredentialStatus" NOT NULL DEFAULT 'active',
    "lastUsedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProductProviderCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountProviderCredential" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "secretEncrypted" TEXT NOT NULL,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "keyHint" TEXT NOT NULL,
    "config" JSONB,
    "status" "ProviderCredentialStatus" NOT NULL DEFAULT 'active',
    "lastUsedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AccountProviderCredential_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProductProviderCredential_productId_idx" ON "ProductProviderCredential"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductProviderCredential_productId_provider_key" ON "ProductProviderCredential"("productId", "provider");

-- CreateIndex
CREATE INDEX "AccountProviderCredential_accountId_productId_idx" ON "AccountProviderCredential"("accountId", "productId");

-- CreateIndex
CREATE INDEX "AccountProviderCredential_productId_idx" ON "AccountProviderCredential"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "AccountProviderCredential_accountId_productId_provider_key" ON "AccountProviderCredential"("accountId", "productId", "provider");

-- AddForeignKey
ALTER TABLE "ProductProviderCredential" ADD CONSTRAINT "ProductProviderCredential_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountProviderCredential" ADD CONSTRAINT "AccountProviderCredential_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "BillingAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountProviderCredential" ADD CONSTRAINT "AccountProviderCredential_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
