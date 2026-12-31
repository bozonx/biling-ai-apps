import { StaffAccess } from "./staff.js";
import { AdminController } from "./admin-controller.js";
import { MeController } from "./me-controller.js";
import { Database } from "./database.js";
import { WalletService } from "./wallet.js";
import { ProviderCredentialsService } from "./provider-credentials.js";
import { WebhookOutboxService } from "./webhooks.js";
import { ApiKeyInvalidationPublisher } from "./api-key-invalidation.js";
import { BillingController } from "./billing-controller.js";
import { CatalogService } from "./catalog.js";
import { PricingSyncService } from "./pricing-sync.js";
import { EstimateController } from "./estimate.js";
import { OidcJwtVerifier } from "./oidc.js";
import { IdentityResolverService } from "./identity-resolver.js";
import { InternalServiceAuth } from "./internal-auth.js";
import { InternalController } from "./internal-controller.js";
import { Controller, Get, Module } from "@nestjs/common";
@Controller("health")
export class HealthController {
  @Get() health() {
    return { status: "ok", service: "api" };
  }
}
@Module({
  providers: [
    Database,
    WalletService,
    CatalogService,
    PricingSyncService,
    OidcJwtVerifier,
    IdentityResolverService,
    InternalServiceAuth,
    StaffAccess,
    ProviderCredentialsService,
    WebhookOutboxService,
    ApiKeyInvalidationPublisher,
  ],
  controllers: [
    AdminController,
    HealthController,
    EstimateController,
    BillingController,
    InternalController,
    MeController,
  ],
})
export class AppModule {}
