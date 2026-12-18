import { betterAuth, type BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { isPublicRoutableHost } from "@better-auth/core/utils/host";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { Kysely } from "kysely";
import { D1Dialect } from "kysely-d1";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.replace(/\/+$/, "");
}

function validateMetadataUrl(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new TypeError("CIMD metadata URL is invalid.");
  }
  if (parsed.protocol !== "https:") {
    throw new TypeError("CIMD metadata URL must use HTTPS.");
  }
  if (parsed.username || parsed.password) {
    throw new TypeError("CIMD metadata URL must not contain credentials.");
  }
  if (rawUrl.includes("#")) {
    throw new TypeError("CIMD metadata URL must not contain a fragment.");
  }
  if (!isPublicRoutableHost(parsed.hostname)) {
    throw new TypeError("CIMD metadata URL must target a public-routable host.");
  }
}

/**
 * Creates a Workers-safe Client ID Metadata Document fetcher that validates
 * HTTPS public URLs, refuses HTTP redirects (301, 302, 303, 307, 308), and
 * lets 304 Not Modified responses pass through for If-None-Match revalidation.
 */
export function createCimdFetcher(
  fetchImpl: typeof fetch = fetch,
): ClientMetadataResourceFetch {
  return async (input, init) => {
    const request = new Request(input, init);
    if (request.method !== "GET" && request.method !== "HEAD") {
      throw new TypeError("CIMD metadata transport supports only GET and HEAD.");
    }
    validateMetadataUrl(request.url);

    const response = await fetchImpl(request, {
      ...init,
      redirect: "manual",
    });

    if (
      response.redirected ||
      REDIRECT_STATUSES.has(response.status) ||
      (response.status >= 300 && response.status < 400 && response.status !== 304)
    ) {
      throw new TypeError(
        `CIMD metadata fetch refused redirect (HTTP ${response.status}).`,
      );
    }

    // Preserve 304 Not Modified so @better-auth/cimd can revalidate cached entries.
    if (response.status === 304) {
      return response;
    }

    return response;
  };
}

export const fetchClientMetadataResource: ClientMetadataResourceFetch =
  createCimdFetcher();

function buildPersonalCompanyName(user: {
  name?: string | null;
  email: string;
}): string {
  const display = user.name?.trim() || user.email.split("@")[0] || "Personal";
  return `${display}'s Company`;
}

function buildCompanySlug(userId: string): string {
  const shortUser = userId
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 8);
  const suffix = crypto.randomUUID().slice(0, 8);
  return `company-${shortUser || "user"}-${suffix}`;
}

async function ensurePersonalCompany(
  d1: D1Database,
  user: { id: string; name?: string | null; email: string },
): Promise<string> {
  const existing = await d1
    .prepare(
      'SELECT "organizationId" FROM "member" WHERE "userId" = ? ORDER BY "createdAt" ASC LIMIT 1',
    )
    .bind(user.id)
    .first<{ organizationId: string }>();

  if (existing?.organizationId) {
    return existing.organizationId;
  }

  const now = new Date().toISOString();
  const orgId = crypto.randomUUID();
  const memberId = crypto.randomUUID();
  const name = buildPersonalCompanyName(user);
  const slug = buildCompanySlug(user.id);

  await d1
    .prepare(
      'INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)',
    )
    .bind(orgId, name, slug, now)
    .run();

  await d1
    .prepare(
      'INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
    )
    .bind(memberId, orgId, user.id, "admin", now)
    .run();

  return orgId;
}

export interface BuildAuthOptionsInput {
  baseURL: string;
  secret: string;
  database: BetterAuthOptions["database"];
  d1?: D1Database;
}

function buildTrustedOrigins(normalizedBaseUrl: string): string[] | undefined {
  try {
    const parsed = new URL(normalizedBaseUrl);
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      const portPart = parsed.port ? `:${parsed.port}` : "";
      return [`http://localhost${portPart}`, `http://127.0.0.1${portPart}`];
    }
  } catch {
    // Fall back to Better Auth's default baseURL origin trust.
  }
  return undefined;
}

/**
 * Shared Better Auth options used both by the Cloudflare Worker runtime and the
 * `npx auth generate` CLI schema generator.
 */
export function buildAuthOptions({
  baseURL,
  secret,
  database,
  d1,
}: BuildAuthOptionsInput): BetterAuthOptions {
  const normalizedBaseUrl = normalizeBaseUrl(baseURL);
  const trustedOrigins = buildTrustedOrigins(normalizedBaseUrl);

  return {
    baseURL: normalizedBaseUrl,
    ...(trustedOrigins ? { trustedOrigins } : {}),
    secret,
    database,
    // Disable Better Auth JWT plugin's standalone /token route so OAuth token
    // issuance flows exclusively through @better-auth/mcp's /oauth2/token.
    disabledPaths: ["/token"],
    emailAndPassword: {
      enabled: true,
    },
    plugins: [
      jwt({
        disableSettingJwtHeader: true,
      }),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: `${normalizedBaseUrl}/mcp`,
        // Keep Dynamic Client Registration only as the spec-allowed fallback
        // for older MCP clients; modern clients use CIMD below.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        scopes: ["openid", "profile", "email", "offline_access"],
        clientRegistrationAllowedScopes: [
          "openid",
          "profile",
          "email",
          "offline_access",
        ],
        postLogin: {
          page: "/select-company",
          consentReferenceId: ({ session }) => {
            const activeOrg = session.activeOrganizationId;
            return typeof activeOrg === "string" && activeOrg.length > 0
              ? activeOrg
              : undefined;
          },
          shouldRedirect: ({ session }) => !session.activeOrganizationId,
        },
        customAccessTokenClaims: ({ referenceId }) =>
          referenceId ? { org_id: referenceId } : {},
      }),
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
      organization({
        creatorRole: "admin",
      }),
    ],
    databaseHooks: d1
      ? {
          user: {
            create: {
              after: async (user) => {
                await ensurePersonalCompany(d1, {
                  id: user.id,
                  name: typeof user.name === "string" ? user.name : null,
                  email: user.email,
                });
              },
            },
          },
          session: {
            create: {
              before: async (session) => {
                const activeOrg = session.activeOrganizationId;
                if (typeof activeOrg === "string" && activeOrg.length > 0) {
                  return;
                }

                const userRow = await d1
                  .prepare('SELECT "id", "name", "email" FROM "user" WHERE "id" = ?')
                  .bind(session.userId)
                  .first<{ id: string; name: string | null; email: string }>();

                if (!userRow) {
                  return;
                }

                const orgId = await ensurePersonalCompany(d1, userRow);
                return {
                  data: {
                    ...session,
                    activeOrganizationId: orgId,
                  },
                };
              },
            },
          },
        }
      : undefined,
  };
}

export type CompanyRole = "admin" | "member";

export interface McpUserContext {
  userId: string;
  orgId: string;
  role: CompanyRole;
}

export function normalizeCompanyRole(rawRole: string): CompanyRole {
  return rawRole === "admin" || rawRole === "owner" ? "admin" : "member";
}

/**
 * Re-checks the caller's live membership and role in D1 on every request so
 * role changes or removals take effect immediately without waiting for token expiry.
 */
export async function lookupCompanyMembership(
  d1: D1Database,
  orgId: string,
  userId: string,
): Promise<{ role: CompanyRole } | null> {
  const row = await d1
    .prepare(
      'SELECT "role" FROM "member" WHERE "organizationId" = ? AND "userId" = ? LIMIT 1',
    )
    .bind(orgId, userId)
    .first<{ role: string }>();

  if (!row) {
    return null;
  }

  return { role: normalizeCompanyRole(row.role) };
}

/**
 * Creates a per-request Better Auth instance bound to Cloudflare D1 via Kysely.
 */
export function createAuth(env: Env, fallbackOrigin?: string) {
  const baseURL = normalizeBaseUrl(
    env.BETTER_AUTH_URL || fallbackOrigin || "http://localhost:8787",
  );
  const kysely = new Kysely<Record<string, unknown>>({
    dialect: new D1Dialect({
      database: env.AUTH_DB as unknown as ConstructorParameters<
        typeof D1Dialect
      >[0]["database"],
    }),
  });

  return betterAuth(
    buildAuthOptions({
      baseURL,
      secret: env.BETTER_AUTH_SECRET,
      database: {
        db: kysely,
        type: "sqlite",
        transaction: false,
      },
      d1: env.AUTH_DB,
    }),
  );
}
