import {
  Injectable,
  Inject,
  UnauthorizedException,
  ForbiddenException,
} from "@nestjs/common";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { Database } from "./database.js";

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

@Injectable()
export class StaffAccess {
  private jwks?: ReturnType<typeof createRemoteJWKSet>;
  constructor(@Inject(Database) private readonly db: Database) {}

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

    const issuer = process.env.STAFF_OIDC_ISSUER;
    const audience = process.env.STAFF_OIDC_AUDIENCE;
    const url = process.env.STAFF_OIDC_JWKS_URL;
    if (!issuer || !audience || !url || !header?.startsWith("Bearer "))
      throw new UnauthorizedException({ code: "STAFF_AUTH_REQUIRED" });
    let subject: string;
    try {
      this.jwks ??= createRemoteJWKSet(new URL(url));
      const { payload } = await jwtVerify(header.slice(7), this.jwks, {
        issuer,
        audience,
        algorithms: ["RS256", "ES256"],
        requiredClaims: ["sub", "exp"],
      });
      subject = payload.sub!;
    } catch {
      throw new UnauthorizedException({ code: "STAFF_AUTH_REQUIRED" });
    }
    const binding = await this.db.identityBinding.findUnique({
      where: { issuer_subject: { issuer, subject } },
      include: { identity: true },
    });
    if (!binding || binding.deletedAt || binding.identity.deletedAt)
      throw new ForbiddenException({ code: "STAFF_ACCESS_DENIED" });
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
