ALTER TABLE "BillingAccount" ADD COLUMN "deletedAt" TIMESTAMPTZ(3);
ALTER TABLE "AccountCustomer" ALTER COLUMN "externalCustomerId" DROP NOT NULL;
ALTER TABLE "CheckoutSession" ALTER COLUMN "returnUrl" DROP NOT NULL;
ALTER TABLE "Partner" ADD COLUMN "disabledAt" TIMESTAMPTZ(3);
ALTER TABLE "ProductEntitlementKey" ADD COLUMN "deprecatedAt" TIMESTAMPTZ(3);
ALTER TABLE "ProductQuotaKey" ADD COLUMN "deprecatedAt" TIMESTAMPTZ(3);

UPDATE "BillingAccount" AS account
SET "deletedAt" = deletion."createdAt"
FROM (
  SELECT "targetId", min("createdAt") AS "createdAt"
  FROM "AdminAuditLog"
  WHERE action = 'account.delete' AND "targetType" = 'BillingAccount'
  GROUP BY "targetId"
) AS deletion
WHERE account.id::text = deletion."targetId" AND account.status = 'deleted';

-- Stage the references needed for provider work before clearing customer IDs.
INSERT INTO "AdminTask" ("id", "kind", "dedupeKey", "accountId", "details")
SELECT gen_random_uuid(), 'account_provider_erasure',
       'account-provider-erasure:' || account.id, account.id,
       jsonb_build_object(
         'customers', coalesce(customers.items, '[]'::jsonb),
         'subscriptions', coalesce(subscriptions.items, '[]'::jsonb)
       )
FROM "BillingAccount" AS account
CROSS JOIN LATERAL (
  SELECT jsonb_agg(jsonb_build_object(
    'source', customer.source, 'externalCustomerId', customer."externalCustomerId"
  )) AS items
  FROM "AccountCustomer" AS customer
  WHERE customer."accountId" = account.id AND customer.source <> 'manual'
    AND customer."externalCustomerId" IS NOT NULL
) AS customers
CROSS JOIN LATERAL (
  SELECT jsonb_agg(jsonb_build_object(
    'source', subscription.source, 'externalCustomerId', subscription."externalCustomerId",
    'externalSubscriptionId', subscription."externalSubscriptionId", 'status', subscription.status
  )) AS items
  FROM "Subscription" AS subscription
  WHERE subscription."accountId" = account.id AND subscription.source <> 'manual'
) AS subscriptions
WHERE account.status = 'deleted'
  AND (customers.items IS NOT NULL OR subscriptions.items IS NOT NULL)
ON CONFLICT ("dedupeKey") DO NOTHING;

UPDATE "AccountCustomer" AS customer
SET "externalCustomerId" = NULL
FROM "BillingAccount" AS account
WHERE customer."accountId" = account.id AND account.status = 'deleted'
  AND customer."externalCustomerId" IS NOT NULL;

UPDATE "Subscription" AS subscription
SET "externalCustomerId" = NULL
FROM "BillingAccount" AS account
WHERE subscription."accountId" = account.id AND account.status = 'deleted'
  AND subscription."externalCustomerId" IS NOT NULL;

UPDATE "Subscription" AS subscription
SET status = 'expired', "endedAt" = coalesce(account."deletedAt", CURRENT_TIMESTAMP)
FROM "BillingAccount" AS account
WHERE subscription."accountId" = account.id AND account.status = 'deleted'
  AND subscription.source = 'manual' AND subscription.status <> 'expired';

UPDATE "CheckoutSession" AS session
SET "returnUrl" = NULL,
    status = CASE WHEN session.status = 'pending' THEN 'expired'::"CheckoutSessionStatus" ELSE session.status END
FROM "BillingAccount" AS account
WHERE session."accountId" = account.id AND account.status = 'deleted';

UPDATE "Partner" AS partner
SET "disabledAt" = coalesce(account."deletedAt", CURRENT_TIMESTAMP)
FROM "BillingAccount" AS account
WHERE partner."accountId" = account.id AND account.status = 'deleted'
  AND partner."disabledAt" IS NULL;

UPDATE "ReferralCode" AS code
SET "disabledAt" = partner."disabledAt"
FROM "Partner" AS partner
JOIN "BillingAccount" AS account ON account.id = partner."accountId"
WHERE code."partnerId" = partner.id AND account.status = 'deleted'
  AND code."disabledAt" IS NULL;

UPDATE "BillingAccount"
SET "emailVerifiedAt" = NULL, "externalRef" = CASE WHEN kind = 'personal' THEN NULL ELSE "externalRef" END
WHERE status = 'deleted';
