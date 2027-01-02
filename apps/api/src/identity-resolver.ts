import {
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
} from "@nestjs/common";
import { Database } from "./database.js";
import {
  OidcJwtVerifier,
  type OidcUserInfo,
  type OidcVerifierConfig,
} from "./oidc.js";
import { WalletService } from "./wallet.js";

export interface ResolveIdentityInput {
  issuer: string;
  subject: string;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
  accessToken?: string;
  oidcConfig?: OidcVerifierConfig;
  productId?: string;
  requireActive?: boolean;
}

export interface ResolvedIdentity {
  identityId: string;
  accountId: string;
  status: "active" | "suspended" | "deleted";
  email: string | null;
  emailVerifiedAt: Date | null;
  created: boolean;
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}

@Injectable()
export class IdentityResolverService {
  private readonly oidc: OidcJwtVerifier;

  constructor(
    @Inject(Database) private readonly db: Database,
    @Optional() @Inject(OidcJwtVerifier) verifier?: OidcJwtVerifier,
    @Optional() @Inject(WalletService) private readonly wallets?: WalletService,
  ) {
    this.oidc = verifier ?? new OidcJwtVerifier();
  }

  private assertAccountActive(
    status: "active" | "suspended" | "deleted",
    requireActive: boolean,
  ): void {
    if (!requireActive) return;
    if (status === "suspended") {
      throw new ForbiddenException({ code: "ACCOUNT_SUSPENDED" });
    }
    if (status === "deleted") {
      throw new ForbiddenException({ code: "ACCOUNT_DELETED" });
    }
  }

  private async maybeFetchUserInfo(
    input: ResolveIdentityInput,
  ): Promise<OidcUserInfo | null> {
    if (!input.accessToken || !input.oidcConfig) return null;
    return this.oidc.fetchUserInfo(input.accessToken, input.oidcConfig);
  }

  private async syncAccountEmail(
    account: {
      id: string;
      email: string | null;
      emailVerifiedAt: Date | null;
    },
    email: string | undefined,
    emailVerified: boolean | undefined,
  ): Promise<{ email: string | null; emailVerifiedAt: Date | null }> {
    const nextEmail = email ?? account.email;
    const emailChanged = email !== undefined && email !== account.email;
    const shouldVerify =
      !emailChanged &&
      emailVerified === true &&
      account.emailVerifiedAt === null;

    if (!shouldVerify && !emailChanged) {
      return { email: account.email, emailVerifiedAt: account.emailVerifiedAt };
    }

    const nextEmailVerifiedAt = emailChanged
      ? emailVerified === true
        ? new Date()
        : null
      : new Date();
    await this.db.billingAccount.update({
      where: { id: account.id, status: { not: "deleted" } },
      data: {
        ...(emailChanged ? { email: nextEmail } : {}),
        emailVerifiedAt: nextEmailVerifiedAt,
      },
    });
    return { email: nextEmail, emailVerifiedAt: nextEmailVerifiedAt };
  }

  private async findActiveBinding(issuer: string, subject: string) {
    return this.db.identityBinding.findUnique({
      where: { issuer_subject: { issuer, subject } },
      include: {
        identity: {
          include: { personalAccount: true },
        },
      },
    });
  }

  async resolveOrCreate(
    input: ResolveIdentityInput,
  ): Promise<ResolvedIdentity> {
    const requireActive = input.requireActive ?? true;
    const existing = await this.findActiveBinding(input.issuer, input.subject);

    if (
      existing &&
      !existing.deletedAt &&
      !existing.identity.deletedAt &&
      existing.identity.personalAccount
    ) {
      const account = existing.identity.personalAccount;
      if (account.status === "deleted") {
        throw new ForbiddenException({ code: "ACCOUNT_DELETED" });
      }
      let email = input.email;
      let emailVerified = input.emailVerified;
      let displayName = input.displayName;

      if (emailVerified !== true && account.emailVerifiedAt === null) {
        const userInfo = await this.maybeFetchUserInfo(input);
        if (userInfo) {
          email = email ?? userInfo.email;
          emailVerified = emailVerified ?? userInfo.emailVerified;
          displayName = displayName ?? userInfo.name;
        }
      }

      if (existing.identity.displayName === null && displayName) {
        await this.db.identity.update({
          where: { id: existing.identityId, deletedAt: null },
          data: { displayName },
        });
      }

      const synced = await this.syncAccountEmail(account, email, emailVerified);
      if (
        input.productId &&
        account.status === "active" &&
        synced.emailVerifiedAt !== null &&
        this.wallets
      ) {
        await this.wallets.ensureDefaultPlanGrantForAccount(
          account.id,
          input.productId,
        );
      }

      this.assertAccountActive(account.status, requireActive);
      return {
        identityId: existing.identityId,
        accountId: account.id,
        status: account.status,
        email: synced.email,
        emailVerifiedAt: synced.emailVerifiedAt,
        created: false,
      };
    }

    let email = input.email;
    let emailVerified = input.emailVerified;
    let displayName = input.displayName;
    if (email === undefined || emailVerified === undefined) {
      const userInfo = await this.maybeFetchUserInfo(input);
      if (userInfo) {
        email = email ?? userInfo.email;
        emailVerified = emailVerified ?? userInfo.emailVerified;
        displayName = displayName ?? userInfo.name;
      }
    }

    try {
      const result = await this.db.$transaction(async (tx) => {
        const txExisting = await tx.identityBinding.findUnique({
          where: {
            issuer_subject: { issuer: input.issuer, subject: input.subject },
          },
          include: {
            identity: {
              include: { personalAccount: true },
            },
          },
        });

        if (
          txExisting &&
          !txExisting.deletedAt &&
          !txExisting.identity.deletedAt
        ) {
          if (txExisting.identity.personalAccount) {
            const acc = txExisting.identity.personalAccount;
            if (
              input.productId &&
              acc.status === "active" &&
              acc.emailVerifiedAt !== null &&
              this.wallets
            ) {
              await this.wallets.ensureDefaultPlanGrant(
                tx,
                acc.id,
                input.productId,
              );
            }
            return {
              identityId: txExisting.identityId,
              accountId: acc.id,
              status: acc.status,
              email: acc.email,
              emailVerifiedAt: acc.emailVerifiedAt,
              created: false,
            };
          }

          const emailVerifiedAt = emailVerified === true ? new Date() : null;
          const account = await tx.billingAccount.create({
            data: {
              kind: "personal",
              ownerIdentityId: txExisting.identityId,
              personalOwnerId: txExisting.identityId,
              email: email ?? null,
              emailVerifiedAt,
            },
          });
          if (input.productId && emailVerifiedAt !== null && this.wallets) {
            await this.wallets.ensureDefaultPlanGrant(
              tx,
              account.id,
              input.productId,
            );
          }
          return {
            identityId: txExisting.identityId,
            accountId: account.id,
            status: account.status,
            email: account.email,
            emailVerifiedAt: account.emailVerifiedAt,
            created: true,
          };
        }

        if (txExisting) {
          await tx.identityBinding.update({
            where: { id: txExisting.id },
            data: { issuer: null, subject: null },
          });
        }

        const identity = await tx.identity.create({
          data: { displayName: displayName ?? null },
        });
        await tx.identityBinding.create({
          data: {
            identityId: identity.id,
            issuer: input.issuer,
            subject: input.subject,
          },
        });
        const emailVerifiedAt = emailVerified === true ? new Date() : null;
        const account = await tx.billingAccount.create({
          data: {
            kind: "personal",
            ownerIdentityId: identity.id,
            personalOwnerId: identity.id,
            email: email ?? null,
            emailVerifiedAt,
          },
        });
        if (input.productId && emailVerifiedAt !== null && this.wallets) {
          await this.wallets.ensureDefaultPlanGrant(
            tx,
            account.id,
            input.productId,
          );
        }
        return {
          identityId: identity.id,
          accountId: account.id,
          status: account.status,
          email: account.email,
          emailVerifiedAt: account.emailVerifiedAt,
          created: true,
        };
      });

      this.assertAccountActive(result.status, requireActive);
      return result;
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      const raced = await this.findActiveBinding(input.issuer, input.subject);
      if (
        !raced ||
        raced.deletedAt ||
        raced.identity.deletedAt ||
        !raced.identity.personalAccount
      ) {
        throw error;
      }
      const account = raced.identity.personalAccount;
      if (
        input.productId &&
        account.status === "active" &&
        account.emailVerifiedAt !== null &&
        this.wallets
      ) {
        await this.wallets.ensureDefaultPlanGrantForAccount(
          account.id,
          input.productId,
        );
      }
      this.assertAccountActive(account.status, requireActive);
      return {
        identityId: raced.identityId,
        accountId: account.id,
        status: account.status,
        email: account.email,
        emailVerifiedAt: account.emailVerifiedAt,
        created: false,
      };
    }
  }
}
