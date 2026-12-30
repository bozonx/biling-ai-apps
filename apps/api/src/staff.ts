import {
  Injectable,
  Inject,
  Optional,
  UnauthorizedException,
  ForbiddenException,
} from "@nestjs/common";
import { Database } from "./database.js";
import { OidcJwtVerifier, readStaffOidcConfig } from "./oidc.js";

const DEV_STAFF_IDENTITY_ID = "0193a000-0000-7000-8000-000000000004";

export type StaffRole = "owner" | "admin" | "analyst" | "support" | "viewer";

export type StaffPermission =
  | "analytics:read"
  | "catalog:read"
  | "catalog:write"
  | "customers:read"
  | "customers:write"
  | "integrations:read"
  | "integrations:write"
  | "audit:read"
  | "staff:read"
  | "staff:manage";

const ALL_PERMISSIONS: readonly StaffPermission[] = [
  "analytics:read",
  "catalog:read",
  "catalog:write",
  "customers:read",
  "customers:write",
  "integrations:read",
  "integrations:write",
  "audit:read",
  "staff:read",
  "staff:manage",
];

export const ROLE_PERMISSIONS: Record<StaffRole, readonly StaffPermission[]> = {
  owner: ALL_PERMISSIONS,
  admin: [
    "catalog:read",
    "catalog:write",
    "customers:read",
    "customers:write",
    "integrations:read",
    "integrations:write",
    "audit:read",
    "staff:read",
  ],
  analyst: ["analytics:read", "catalog:read", "customers:read"],
  support: ["catalog:read", "customers:read", "customers:write"],
  viewer: ["analytics:read", "catalog:read", "customers:read", "audit:read"],
};

export function permissionsForRoles(
  roles: readonly string[],
): StaffPermission[] {
  const result = new Set<StaffPermission>();
  for (const role of roles) {
    const perms = ROLE_PERMISSIONS[role as StaffRole];
    if (perms) {
      for (const perm of perms) result.add(perm);
    }
  }
  return [...result];
}

export interface ResolvedStaff {
  identityId: string;
  roles: StaffRole[];
  permissions: StaffPermission[];
}

export function parseBootstrapOwnerSubjects(
  raw: string | undefined = process.env.STAFF_BOOTSTRAP_OWNER_SUBJECTS,
): Set<string> {
  const result = new Set<string>();
  if (!raw) return result;
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed) result.add(trimmed);
  }
  return result;
}

@Injectable()
export class StaffAccess {
  private readonly oidc: OidcJwtVerifier;
  constructor(
    @Inject(Database) private readonly db: Database,
    @Optional() @Inject(OidcJwtVerifier) verifier?: OidcJwtVerifier,
  ) {
    this.oidc = verifier ?? new OidcJwtVerifier();
  }

  async resolveStaff(header: string | undefined): Promise<ResolvedStaff> {
    if (
      process.env.NODE_ENV !== "production" &&
      process.env.DEV_ACCOUNT_ENABLED === "true" &&
      header === "Bearer dev-admin"
    ) {
      await this.db.identity.upsert({
        where: { id: DEV_STAFF_IDENTITY_ID },
        create: { id: DEV_STAFF_IDENTITY_ID },
        update: {},
      });
      await this.db.staffRole.upsert({
        where: {
          identityId_role: { identityId: DEV_STAFF_IDENTITY_ID, role: "owner" },
        },
        create: { identityId: DEV_STAFF_IDENTITY_ID, role: "owner" },
        update: {},
      });
      return {
        identityId: DEV_STAFF_IDENTITY_ID,
        roles: ["owner"],
        permissions: permissionsForRoles(["owner"]),
      };
    }

    const oidcConfig = readStaffOidcConfig();
    if (!oidcConfig || !header?.startsWith("Bearer "))
      throw new UnauthorizedException({ code: "STAFF_AUTH_REQUIRED" });
    let subject: string;
    try {
      const claims = await this.oidc.verify(header.slice(7), oidcConfig);
      subject = claims.subject;
    } catch {
      throw new UnauthorizedException({ code: "STAFF_AUTH_REQUIRED" });
    }
    let binding = await this.db.identityBinding.findUnique({
      where: { issuer_subject: { issuer: oidcConfig.issuer, subject } },
      include: { identity: true },
    });

    const isBootstrapOwner = parseBootstrapOwnerSubjects().has(subject);
    if (!binding && isBootstrapOwner) {
      try {
        const created = await this.db.identity.create({
          data: {
            bindings: {
              create: {
                issuer: oidcConfig.issuer,
                subject,
              },
            },
          },
          include: {
            bindings: {
              where: { issuer: oidcConfig.issuer, subject },
            },
          },
        });
        const createdBinding = created.bindings[0];
        if (createdBinding) {
          binding = { ...createdBinding, identity: created };
        }
      } catch {
        binding = await this.db.identityBinding.findUnique({
          where: { issuer_subject: { issuer: oidcConfig.issuer, subject } },
          include: { identity: true },
        });
      }
    }

    if (!binding || binding.deletedAt || binding.identity.deletedAt)
      throw new ForbiddenException({ code: "STAFF_ACCESS_DENIED" });

    if (isBootstrapOwner) {
      await this.db.staffRole.upsert({
        where: {
          identityId_role: { identityId: binding.identityId, role: "owner" },
        },
        create: { identityId: binding.identityId, role: "owner" },
        update: {},
      });
    }

    const roleRows = await this.db.staffRole.findMany({
      where: { identityId: binding.identityId },
    });
    const roles = roleRows.map(({ role }) => role as StaffRole);
    if (roles.length === 0)
      throw new ForbiddenException({ code: "STAFF_ACCESS_DENIED" });
    return {
      identityId: binding.identityId,
      roles,
      permissions: permissionsForRoles(roles),
    };
  }

  async authorize(
    header: string | undefined,
    requirement: boolean | StaffPermission = false,
  ): Promise<string> {
    const resolved = await this.resolveStaff(header);
    if (requirement === false) {
      return resolved.identityId;
    }
    if (requirement === true) {
      if (
        !resolved.roles.some((role) => role === "owner" || role === "admin")
      ) {
        throw new ForbiddenException({ code: "STAFF_ACCESS_DENIED" });
      }
      return resolved.identityId;
    }
    if (!resolved.permissions.includes(requirement)) {
      throw new ForbiddenException({ code: "STAFF_ACCESS_DENIED" });
    }
    return resolved.identityId;
  }
}
