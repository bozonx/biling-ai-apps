import { DevAccountController } from "../../apps/api/src/dev-account.js";
import type { Database } from "../../apps/api/src/database.js";
import type { WalletService } from "../../apps/api/src/wallet.js";

test("development account is disabled by default and always disabled in production", async () => {
  const previous = { ...process.env };
  try {
    const db = {
      billingAccount: {
        findUnique: async () => ({
          id: process.env.DEV_ACCOUNT_ID,
          email: "dev@example.com",
          country: "US",
          locale: "en-US",
          status: "active",
          owner: { displayName: "Dev User" },
          wallets: [],
        }),
      },
    } as unknown as Database;
    const controller = new DevAccountController(db, {} as WalletService);
    delete process.env.DEV_ACCOUNT_ENABLED;
    await expect(controller.account()).rejects.toThrow();
    process.env.DEV_ACCOUNT_ENABLED = "true";
    process.env.NODE_ENV = "production";
    await expect(controller.account()).rejects.toThrow();
    process.env.NODE_ENV = "test";
    process.env.DEV_ACCOUNT_ID = "019a85e0-1111-7111-8111-111111111111";
    process.env.DEV_PRODUCT_ID = "019a85e0-1111-7111-8111-111111111112";
    const result = await controller.account();
    expect(result.accountId).toBe(process.env.DEV_ACCOUNT_ID);
    expect(result.email).toBe("dev@example.com");
  } finally {
    process.env = previous;
  }
});
