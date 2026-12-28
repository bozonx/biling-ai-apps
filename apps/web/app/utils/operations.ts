import { defineLocaleKeys, localeKeyFor } from "./locale-keys";

const operationKinds = defineLocaleKeys({
  accrual: "operations.kinds.accrual",
  purchase: "operations.kinds.purchase",
  grant: "operations.kinds.grant",
  commit: "operations.kinds.commit",
  expiry: "operations.kinds.expiry",
  refund: "operations.kinds.refund",
  revoke: "operations.kinds.revoke",
  adjustment: "operations.kinds.adjustment",
});

const bucketKinds = defineLocaleKeys({
  plan: "wallet.bucketKinds.plan",
  pack: "wallet.bucketKinds.pack",
  promo: "wallet.bucketKinds.promo",
  referral: "wallet.bucketKinds.referral",
  compensation: "wallet.bucketKinds.compensation",
  trial: "wallet.bucketKinds.trial",
});

export function operationKindLabel(kind: string): string {
  const { $i18n } = useNuxtApp();
  return $i18n.t(localeKeyFor(operationKinds, kind));
}

export function bucketKindLabel(kind: string): string {
  const { $i18n } = useNuxtApp();
  return $i18n.t(localeKeyFor(bucketKinds, kind));
}
