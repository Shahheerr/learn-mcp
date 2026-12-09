import { env } from "cloudflare:workers";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import {
  createAuth,
  lookupCompanyMembership,
  normalizeCompanyRole,
  type McpUserContext,
} from "./auth";
import {
  renderConsentPage,
  renderSelectCompanyPage,
  renderSignInPage,
  type CompanyChoice,
} from "./pages";
import { createServer } from "./server";

function extractMcpUserContext(authInfo: AuthInfo | undefined): McpUserContext {
  const extra = authInfo?.extra;
  if (
    !extra ||
    typeof extra.userId !== "string" ||
    typeof extra.orgId !== "string" ||
    (extra.role !== "admin" && extra.role !== "member")
  ) {
    throw new Error("Missing verified MCP user context.");
  }
  return {
    userId: extra.userId,
    orgId: extra.orgId,
    role: extra.role,
  };
}

// Create the handler once at module scope. Each authenticated request invokes
// the factory with its own verified `ctx.authInfo`, so no user or company state
// is shared across requests.
const mcpHandler: StatelessMcpHandler = createMcpHandler((ctx) =>
  createServer(env, {
    auth: extractMcpUserContext(ctx.authInfo),
    onResourcesChanged: () => mcpHandler.notify.resourcesChanged(),
  }),
);

function jsonRpcForbidden(message: string): Response {
  return Response.json(
    {
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message,
      },
      id: null,
    },
    { status: 403 },
  );
}

function redirectToSignIn(url: URL): Response {
  return Response.redirect(new URL(`/sign-in${url.search}`, url.origin), 302);
}

async function listUserCompanies(
  d1: D1Database,
  userId: string,
  activeOrganizationId: string | null | undefined,
): Promise<CompanyChoice[]> {
  const rows = await d1
    .prepare(
      `SELECT o."id" AS id, o."name" AS name, m."role" AS role
       FROM "member" m
       INNER JOIN "organization" o ON o."id" = m."organizationId"
       WHERE m."userId" = ?
       ORDER BY m."createdAt" ASC`,
    )
    .bind(userId)
    .all<{ id: string; name: string; role: string }>();

  return rows.results.map((row) => ({
    id: row.id,
    name: row.name,
    role: normalizeCompanyRole(row.role),
    isActive: row.id === activeOrganizationId,
  }));
}

function getActiveOrganizationId(session: Record<string, unknown>): string | null {
  return typeof session.activeOrganizationId === "string" &&
    session.activeOrganizationId.length > 0
    ? session.activeOrganizationId
    : null;
}

async function handleSelectCompanyPage(
  request: Request,
  url: URL,
  requestEnv: Env,
  auth: ReturnType<typeof createAuth>,
): Promise<Response> {
  const sessionResult = await auth.api.getSession({
    headers: request.headers,
  });
  if (!sessionResult) {
    return redirectToSignIn(url);
  }

  const activeOrgId = getActiveOrganizationId(
    sessionResult.session as Record<string, unknown>,
  );
  const companies = await listUserCompanies(
    requestEnv.AUTH_DB,
    sessionResult.user.id,
    activeOrgId,
  );
  if (companies.length === 0) {
    return new Response("No company membership found for this account.", {
      status: 403,
    });
  }

  return renderSelectCompanyPage(
    sessionResult.user.email,
    companies,
    url.search.slice(1),
  );
}

async function handleConsentPage(
  request: Request,
  url: URL,
  requestEnv: Env,
  auth: ReturnType<typeof createAuth>,
): Promise<Response> {
  const sessionResult = await auth.api.getSession({
    headers: request.headers,
  });
  if (!sessionResult) {
    return redirectToSignIn(url);
  }

  const activeOrgId = getActiveOrganizationId(
    sessionResult.session as Record<string, unknown>,
  );
  const companies = await listUserCompanies(
    requestEnv.AUTH_DB,
    sessionResult.user.id,
    activeOrgId,
  );
  const activeCompany =
    companies.find((c) => c.id === activeOrgId) ?? companies[0];
  if (!activeCompany) {
    return Response.redirect(
      new URL(`/select-company${url.search}`, url.origin),
      302,
    );
  }

  const clientId = url.searchParams.get("client_id") ?? "MCP client";
  const clientRow = await requestEnv.AUTH_DB.prepare(
    'SELECT "name", "uri" FROM "oauthClient" WHERE "clientId" = ? LIMIT 1',
  )
    .bind(clientId)
    .first<{ name: string | null; uri: string | null }>();

  const scopes = (url.searchParams.get("scope") ?? "")
    .split(" ")
    .map((s) => s.trim())
    .filter(Boolean);

  return renderConsentPage({
    userEmail: sessionResult.user.email,
    userName: sessionResult.user.name,
    clientId,
    clientName: clientRow?.name || clientId,
    clientUri: clientRow?.uri ?? null,
    scopes,
    company: {
      id: activeCompany.id,
      name: activeCompany.name,
      role: activeCompany.role,
    },
    hasMultipleCompanies: companies.length > 1,
    oauthQuery: url.search.slice(1),
  });
}

async function handleWellKnownFallback(
  request: Request,
  url: URL,
  auth: ReturnType<typeof createAuth>,
): Promise<Response> {
  const primary = await auth.handler(request);
  if (primary.status !== 404) {
    return primary;
  }

  // Better Auth's issuer defaults to <origin>/api/auth, so its built-in
  // metadata routes sit at /.well-known/oauth-authorization-server/api/auth and
  // /api/auth/.well-known/openid-configuration. Expose the root paths too so
  // clients probing the resource origin directly still discover them.
  if (url.pathname === "/.well-known/oauth-authorization-server") {
    const rewritten = new URL(request.url);
    rewritten.pathname = "/.well-known/oauth-authorization-server/api/auth";
    return auth.handler(new Request(rewritten.toString(), request));
  }
  if (url.pathname === "/.well-known/openid-configuration") {
    const rewritten = new URL(request.url);
    rewritten.pathname = "/api/auth/.well-known/openid-configuration";
    return auth.handler(new Request(rewritten.toString(), request));
  }

  return primary;
}

export default {
  async fetch(
    request: Request,
    requestEnv: Env,
    _ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const baseUrl = (requestEnv.BETTER_AUTH_URL || url.origin).replace(
      /\/+$/,
      "",
    );
    const auth = createAuth(requestEnv, url.origin);

    if (url.pathname === "/sign-in" && request.method === "GET") {
      return renderSignInPage(url.search.slice(1));
    }

    if (url.pathname === "/select-company" && request.method === "GET") {
      return handleSelectCompanyPage(request, url, requestEnv, auth);
    }

    if (url.pathname === "/consent" && request.method === "GET") {
      return handleConsentPage(request, url, requestEnv, auth);
    }

    if (url.pathname.startsWith("/.well-known/")) {
      return handleWellKnownFallback(request, url, auth);
    }

    if (url.pathname.startsWith("/api/auth/")) {
      return auth.handler(request);
    }

    if (url.pathname === "/mcp") {
      // Allow CORS preflight without requiring a Bearer token.
      if (request.method === "OPTIONS") {
        return mcpHandler.fetch(request);
      }

      const mcpResource = `${baseUrl}/mcp`;
      const protectedMcp = requireMcpAuth(
        auth,
        async (authedRequest, claims) => {
          const userId =
            typeof claims.sub === "string" && claims.sub.length > 0
              ? claims.sub
              : null;
          const orgId =
            typeof claims.org_id === "string" && claims.org_id.length > 0
              ? claims.org_id
              : null;

          if (!userId || !orgId) {
            return jsonRpcForbidden(
              "Forbidden: access token is missing verified user or company identity.",
            );
          }

          const membership = await lookupCompanyMembership(
            requestEnv.AUTH_DB,
            orgId,
            userId,
          );
          if (!membership) {
            return jsonRpcForbidden(
              "Forbidden: active company membership is required.",
            );
          }

          const bearerHeader =
            authedRequest.headers.get("authorization") ?? "";
          const token = bearerHeader.replace(/^Bearer\s+/i, "").trim();
          const clientId =
            typeof claims.azp === "string"
              ? claims.azp
              : typeof claims.client_id === "string"
                ? claims.client_id
                : "";
          const scopes =
            typeof claims.scope === "string"
              ? claims.scope.split(" ").filter(Boolean)
              : [];

          const authInfo: AuthInfo = {
            token,
            clientId,
            scopes,
            ...(typeof claims.exp === "number"
              ? { expiresAt: claims.exp }
              : {}),
            resource: new URL(mcpResource),
            extra: {
              userId,
              orgId,
              role: membership.role,
            } satisfies McpUserContext,
          };

          return mcpHandler.fetch(authedRequest, { authInfo });
        },
        {
          resource: mcpResource,
        },
      );

      return protectedMcp(request);
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
