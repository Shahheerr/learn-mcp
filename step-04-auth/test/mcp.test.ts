import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import migrationSql from "../migrations/0001_auth.sql?raw";
import { createCimdFetcher } from "../src/auth";

const BASE_URL = "http://localhost:8787";
const MCP_URL = `${BASE_URL}/mcp`;
const MCP_PROTOCOL_VERSION = "2026-07-28";

interface JsonRpcResponse<T = unknown> {
  jsonrpc: "2.0";
  id: number | string;
  result?: T;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

interface JsonRpcNotification<T = Record<string, unknown>> {
  jsonrpc: "2.0";
  method: string;
  params?: T;
}

interface ToolCallResultPayload {
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

interface ToolsListPayload {
  tools: Array<{
    name: string;
    annotations?: {
      title?: string;
      readOnlyHint?: boolean;
      destructiveHint?: boolean;
      idempotentHint?: boolean;
      openWorldHint?: boolean;
    };
  }>;
}

interface ResourcesListPayload {
  resources: Array<{
    uri: string;
    name: string;
    title?: string;
    description?: string;
    mimeType?: string;
  }>;
}

interface ReadResourcePayload {
  contents: Array<{
    uri: string;
    mimeType?: string;
    text?: string;
  }>;
}

interface PromptsListPayload {
  prompts: Array<{
    name: string;
    title?: string;
    description?: string;
    arguments?: Array<{
      name: string;
      description?: string;
      required?: boolean;
    }>;
  }>;
}

interface GetPromptPayload {
  description?: string;
  messages: Array<{
    role: string;
    content: {
      type: string;
      text?: string;
    };
  }>;
}

interface NoteSummary {
  id: string;
  title: string;
  category: string;
  account: string | null;
  createdAt: string;
}

interface NoteRecord extends NoteSummary {
  body: string;
}

interface TestAccount {
  userId: string;
  email: string;
  orgId: string;
  cookie: string;
  token: string;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return toBase64Url(new Uint8Array(digest));
}

function extractSessionCookie(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) {
    throw new Error("Expected set-cookie header from Better Auth.");
  }
  return setCookie
    .split(/,(?=[^;]+=[^;]+)/)
    .map((part) => part.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

async function applyMigrationsOnce(): Promise<void> {
  const existing = await env.AUTH_DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'user'",
  ).first();
  if (existing) {
    return;
  }

  const statements = migrationSql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  await env.AUTH_DB.batch(statements.map((sql) => env.AUTH_DB.prepare(sql)));
}

let cachedDcrClientId: string | undefined;

async function getOrRegisterTestClient(): Promise<string> {
  if (cachedDcrClientId) {
    return cachedDcrClientId;
  }

  const res = await exports.default.fetch(
    `${BASE_URL}/api/auth/oauth2/register`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Vitest MCP Client",
        redirect_uris: ["https://client.example.com/callback"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    },
  );
  if (res.status !== 201 && res.status !== 200) {
    throw new Error(
      `DCR client registration failed (${res.status}): ${await res.text()}`,
    );
  }
  const data = (await res.json()) as { client_id: string };
  cachedDcrClientId = data.client_id;
  return cachedDcrClientId;
}

async function mintOAuthTokenForSession(
  cookie: string,
  resource: string = MCP_URL,
): Promise<string> {
  const clientId = await getOrRegisterTestClient();
  const redirectUri = "https://client.example.com/callback";
  const verifier = `verifier-${crypto.randomUUID()}-${crypto.randomUUID()}`;
  const challenge = await sha256Base64Url(verifier);
  const state = crypto.randomUUID();

  const authUrl = new URL(`${BASE_URL}/api/auth/oauth2/authorize`);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("scope", "openid profile email");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("resource", resource);

  const authRes = await exports.default.fetch(authUrl.toString(), {
    method: "GET",
    headers: { Cookie: cookie },
    redirect: "manual",
  });
  if (authRes.status !== 302) {
    throw new Error(
      `Expected 302 from /oauth2/authorize, got ${authRes.status}: ${await authRes.text()}`,
    );
  }

  const location = authRes.headers.get("location");
  if (!location) {
    throw new Error("Missing Location header from /oauth2/authorize.");
  }

  const redirectLocation = new URL(location, BASE_URL);
  let code = redirectLocation.searchParams.get("code");

  if (!code && redirectLocation.pathname === "/consent") {
    const consentRes = await exports.default.fetch(
      `${BASE_URL}/api/auth/oauth2/consent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Cookie: cookie,
        },
        body: JSON.stringify({
          accept: true,
          oauth_query: redirectLocation.search.slice(1),
        }),
      },
    );
    if (!consentRes.ok) {
      throw new Error(
        `Consent failed (${consentRes.status}): ${await consentRes.text()}`,
      );
    }
    const consentJson = (await consentRes.json()) as { url?: string };
    if (!consentJson.url) {
      throw new Error("Consent response missing redirect url.");
    }
    code = new URL(consentJson.url).searchParams.get("code");
  }

  if (!code) {
    throw new Error(`Did not receive authorization code (location: ${location}).`);
  }

  const tokenBody = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: verifier,
    resource,
  });

  const tokenRes = await exports.default.fetch(
    `${BASE_URL}/api/auth/oauth2/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: tokenBody.toString(),
    },
  );
  if (!tokenRes.ok) {
    throw new Error(
      `Token exchange failed (${tokenRes.status}): ${await tokenRes.text()}`,
    );
  }

  const tokenData = (await tokenRes.json()) as { access_token: string };
  return tokenData.access_token;
}

async function createSignedUpAccount(
  name: string,
  email: string,
): Promise<TestAccount> {
  const signUpRes = await exports.default.fetch(
    `${BASE_URL}/api/auth/sign-up/email`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        email,
        password: "Password1234!",
      }),
    },
  );
  if (!signUpRes.ok) {
    throw new Error(
      `Sign up failed (${signUpRes.status}): ${await signUpRes.text()}`,
    );
  }
  const signUpJson = (await signUpRes.json()) as { user: { id: string } };
  const cookie = extractSessionCookie(signUpRes);
  const memberRow = await env.AUTH_DB.prepare(
    'SELECT "organizationId" FROM "member" WHERE "userId" = ? LIMIT 1',
  )
    .bind(signUpJson.user.id)
    .first<{ organizationId: string }>();
  if (!memberRow) {
    throw new Error("Expected personal company membership after sign-up.");
  }

  const token = await mintOAuthTokenForSession(cookie);
  return {
    userId: signUpJson.user.id,
    email,
    orgId: memberRow.organizationId,
    cookie,
    token,
  };
}

function buildMcpHeaders(
  method: string,
  params: Record<string, unknown>,
  token?: string,
  accept = "application/json, text/event-stream",
): Record<string, string> {
  const headers: Record<string, string> = {
    Host: "localhost:8787",
    "Content-Type": "application/json",
    Accept: accept,
    "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
    "Mcp-Method": method,
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (typeof params.name === "string") {
    headers["Mcp-Name"] = params.name;
  } else if (typeof params.uri === "string") {
    headers["Mcp-Name"] = params.uri;
  }
  return headers;
}

function buildMcpBody(
  id: number,
  method: string,
  params: Record<string, unknown>,
): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method,
    params: {
      ...params,
      _meta: {
        [PROTOCOL_VERSION_META_KEY]: MCP_PROTOCOL_VERSION,
        [CLIENT_CAPABILITIES_META_KEY]: {},
      },
    },
  });
}

async function callMcpRaw<T>(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
  token?: string,
): Promise<JsonRpcResponse<T>> {
  const response = await exports.default.fetch(MCP_URL, {
    method: "POST",
    headers: buildMcpHeaders(method, params, token),
    body: buildMcpBody(id, method, params),
  });

  if (response.status !== 200) {
    throw new Error(
      `Expected HTTP 200 from /mcp, got ${response.status}: ${await response.text()}`,
    );
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return (await response.json()) as JsonRpcResponse<T>;
  }

  const sseText = await response.text();
  const dataLine = sseText
    .split("\n")
    .find((line) => line.startsWith("data: "));
  if (!dataLine) {
    throw new Error(`Unexpected MCP response: ${sseText}`);
  }
  return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse<T>;
}

async function callMcp<T>(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
  token?: string,
): Promise<T> {
  const payload = await callMcpRaw<T>(id, method, params, token);
  if (payload.error || payload.result === undefined) {
    throw new Error(`Unexpected JSON-RPC error: ${JSON.stringify(payload.error)}`);
  }
  return payload.result;
}

function createSseEventReader(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  async function nextEvent(): Promise<JsonRpcNotification> {
    while (true) {
      const separatorIndex = buffer.indexOf("\n\n");
      if (separatorIndex !== -1) {
        const frame = buffer.slice(0, separatorIndex);
        buffer = buffer.slice(separatorIndex + 2);
        const dataLines = frame
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice("data: ".length));
        if (dataLines.length > 0) {
          return JSON.parse(dataLines.join("\n")) as JsonRpcNotification;
        }
        continue;
      }

      const { done, value } = await reader.read();
      if (done) {
        throw new Error("SSE stream closed before expected event arrived.");
      }
      buffer += decoder.decode(value, { stream: true });
    }
  }

  return {
    nextEvent,
    close: () => reader.cancel(),
  };
}

describe("learn-mcp-step-04 MCP server", () => {
  let adminUser: TestAccount;
  let otherUser: TestAccount;

  beforeAll(async () => {
    await applyMigrationsOnce();
    adminUser = await createSignedUpAccount(
      "Ayesha Admin",
      `ayesha-${crypto.randomUUID().slice(0, 8)}@stockroom.test`,
    );
    otherUser = await createSignedUpAccount(
      "Bilal Other",
      `bilal-${crypto.randomUUID().slice(0, 8)}@stockroom.test`,
    );
  });

  it("returns 404 for unknown routes and serves HTML auth pages", async () => {
    const rootResponse = await exports.default.fetch(`${BASE_URL}/`);
    expect(rootResponse.status).toBe(404);

    const otherResponse = await exports.default.fetch(`${BASE_URL}/health`);
    expect(otherResponse.status).toBe(404);

    const signInPage = await exports.default.fetch(`${BASE_URL}/sign-in`);
    expect(signInPage.status).toBe(200);
    expect(signInPage.headers.get("content-type")).toContain("text/html");
  });

  it("resumes browser OAuth flow from /sign-in with oauth_query to /consent and callback code", async () => {
    const clientId = await getOrRegisterTestClient();
    const redirectUri = "https://client.example.com/callback";
    const challenge = await sha256Base64Url(`verifier-${crypto.randomUUID()}`);
    const state = crypto.randomUUID();

    const authUrl = new URL(`${BASE_URL}/api/auth/oauth2/authorize`);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("scope", "openid profile email");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("resource", MCP_URL);

    // 1. Unauthenticated browser is redirected to /sign-in?<signedQuery>
    const unauthAuthz = await exports.default.fetch(authUrl.toString(), {
      method: "GET",
      redirect: "manual",
    });
    expect(unauthAuthz.status).toBe(302);
    const signInRedirect = new URL(
      unauthAuthz.headers.get("location") ?? "",
      BASE_URL,
    );
    expect(signInRedirect.pathname).toBe("/sign-in");
    const oauthQuery = signInRedirect.search.slice(1);
    expect(oauthQuery).toContain("sig=");

    // 2. Submitting /api/auth/sign-up/email with oauth_query returns /consent redirect URL
    const signUpRes = await exports.default.fetch(
      `${BASE_URL}/api/auth/sign-up/email`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Origin: BASE_URL,
        },
        body: JSON.stringify({
          name: "Zara Browser",
          email: `zara-${crypto.randomUUID().slice(0, 8)}@stockroom.test`,
          password: "Password1234!",
          oauth_query: oauthQuery,
        }),
      },
    );
    expect(signUpRes.status).toBe(200);
    const cookie = extractSessionCookie(signUpRes);
    const signUpData = (await signUpRes.json()) as {
      redirect?: boolean;
      url?: string;
    };
    expect(signUpData.redirect).toBe(true);
    const consentRedirect = new URL(signUpData.url ?? "", BASE_URL);
    expect(consentRedirect.pathname).toBe("/consent");

    // 3. GET /consent renders HTML showing the client and company
    const consentPageRes = await exports.default.fetch(
      consentRedirect.toString(),
      {
        method: "GET",
        headers: { Cookie: cookie },
      },
    );
    expect(consentPageRes.status).toBe(200);
    const consentHtml = await consentPageRes.text();
    expect(consentHtml).toContain("Vitest MCP Client");
    expect(consentHtml).toContain("Zara Browser&#39;s Company");

    // 4. Approving consent returns callback URL with ?code=...&state=...
    const consentRes = await exports.default.fetch(
      `${BASE_URL}/api/auth/oauth2/consent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Origin: BASE_URL,
          Cookie: cookie,
        },
        body: JSON.stringify({
          accept: true,
          oauth_query: consentRedirect.search.slice(1),
        }),
      },
    );
    expect(consentRes.status).toBe(200);
    const consentPayload = (await consentRes.json()) as { url?: string };
    const callbackUrl = new URL(consentPayload.url ?? "");
    expect(callbackUrl.origin + callbackUrl.pathname).toBe(redirectUri);
    expect(callbackUrl.searchParams.get("code")).toBeTruthy();
    expect(callbackUrl.searchParams.get("state")).toBe(state);
  });

  it("serves OAuth protected resource and authorization server discovery metadata", async () => {
    const prmRes = await exports.default.fetch(
      `${BASE_URL}/.well-known/oauth-protected-resource/mcp`,
    );
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(prm.resource).toBe(MCP_URL);
    expect(prm.authorization_servers).toContain(`${BASE_URL}/api/auth`);

    const asRes = await exports.default.fetch(
      `${BASE_URL}/.well-known/oauth-authorization-server`,
    );
    expect(asRes.status).toBe(200);
    const asMeta = (await asRes.json()) as {
      issuer: string;
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint?: string;
      client_id_metadata_document_supported?: boolean;
    };
    expect(asMeta.issuer).toBe(`${BASE_URL}/api/auth`);
    expect(asMeta.client_id_metadata_document_supported).toBe(true);
    expect(asMeta.registration_endpoint).toBe(
      `${BASE_URL}/api/auth/oauth2/register`,
    );
  });

  it("rejects unauthenticated, invalid, and wrong-audience tokens on /mcp with 401", async () => {
    const unauth = await exports.default.fetch(MCP_URL, {
      method: "POST",
      headers: buildMcpHeaders("tools/list", {}),
      body: buildMcpBody(1, "tools/list", {}),
    });
    expect(unauth.status).toBe(401);
    const wwwAuth = unauth.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain("Bearer");
    expect(wwwAuth).toContain(
      `resource_metadata="${BASE_URL}/.well-known/oauth-protected-resource/mcp"`,
    );

    const badToken = await exports.default.fetch(MCP_URL, {
      method: "POST",
      headers: buildMcpHeaders("tools/list", {}, "not.a.valid.jwt"),
      body: buildMcpBody(2, "tools/list", {}),
    });
    expect(badToken.status).toBe(401);

    // Build a JWT with the same issuer/claims/signature algorithm but a wrong audience.
    const { SignJWT, generateKeyPair } = await import("jose");
    const { privateKey } = await generateKeyPair("RS256");
    const wrongAudJwt = await new SignJWT({
      azp: "some-client",
      org_id: adminUser.orgId,
      scope: "openid profile email",
    })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(`${BASE_URL}/api/auth`)
      .setAudience("https://other-mcp-server.example.com/mcp")
      .setSubject(adminUser.userId)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(privateKey);

    const wrongAudRes = await exports.default.fetch(MCP_URL, {
      method: "POST",
      headers: buildMcpHeaders("tools/list", {}, wrongAudJwt),
      body: buildMcpBody(3, "tools/list", {}),
    });
    expect(wrongAudRes.status).toBe(401);

    // Also test a cryptographically valid Better Auth JWT signed with the server's
    // own active JWK, whose ONLY flaw is targeting another MCP server's audience.
    const { createAuth } = await import("../src/auth");
    const { symmetricDecrypt } = await import("better-auth/crypto");
    const { importJWK } = await import("jose");
    const authCtx = await createAuth(env, BASE_URL).$context;
    const jwkRow = await env.AUTH_DB.prepare(
      'SELECT "id", "privateKey", "alg" FROM "jwks" ORDER BY "createdAt" DESC LIMIT 1',
    ).first<{ id: string; privateKey: string; alg: string | null }>();
    expect(jwkRow).not.toBeNull();
    const decryptedJwk = JSON.parse(
      await symmetricDecrypt({
        key: authCtx.secretConfig,
        data: JSON.parse(jwkRow!.privateKey) as string,
      }),
    ) as Parameters<typeof importJWK>[0];
    const realAlg = jwkRow!.alg ?? "EdDSA";
    const realSigningKey = await importJWK(decryptedJwk, realAlg);
    const replayWrongAudJwt = await new SignJWT({
      azp: "some-client",
      org_id: adminUser.orgId,
      scope: "openid profile email",
    })
      .setProtectedHeader({ alg: realAlg, kid: jwkRow!.id })
      .setIssuer(`${BASE_URL}/api/auth`)
      .setAudience("https://other-mcp-server.example.com/mcp")
      .setSubject(adminUser.userId)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(realSigningKey);

    const replayWrongAudRes = await exports.default.fetch(MCP_URL, {
      method: "POST",
      headers: buildMcpHeaders("tools/list", {}, replayWrongAudJwt),
      body: buildMcpBody(4, "tools/list", {}),
    });
    expect(replayWrongAudRes.status).toBe(401);
  });

  it("lists all five Stockroom tools with accurate annotations", async () => {
    const result = await callMcp<ToolsListPayload>(
      1,
      "tools/list",
      {},
      adminUser.token,
    );
    const byName = new Map(result.tools.map((tool) => [tool.name, tool]));

    expect([...byName.keys()].sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_company_members",
      "list_notes",
    ]);

    expect(byName.get("list_notes")?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    expect(byName.get("list_company_members")?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    expect(byName.get("delete_note")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
  });

  it("supports create_note -> list_notes -> get_note -> delete_note and isolates notes per user", async () => {
    const created = await callMcp<ToolCallResultPayload>(
      10,
      "tools/call",
      {
        name: "create_note",
        arguments: {
          title: "Karachi Foods price list",
          body: "Called Ali at Karachi Foods; wants updated wholesale price list on Friday.",
          category: "pricing",
          account: "Karachi Foods",
        },
      },
      adminUser.token,
    );

    expect(created.isError).not.toBe(true);
    const createdNote = created.structuredContent?.note as NoteRecord;
    expect(createdNote.id).toMatch(/^note_/);

    // Other user cannot see, read, delete, or fetch resource for adminUser's note even with its ID.
    const otherList = await callMcp<ToolCallResultPayload>(
      11,
      "tools/call",
      { name: "list_notes", arguments: {} },
      otherUser.token,
    );
    const otherIds = (otherList.structuredContent?.notes as NoteSummary[]).map(
      (n) => n.id,
    );
    expect(otherIds).not.toContain(createdNote.id);

    const otherGet = await callMcp<ToolCallResultPayload>(
      12,
      "tools/call",
      { name: "get_note", arguments: { id: createdNote.id } },
      otherUser.token,
    );
    expect(otherGet.isError).toBe(true);

    const otherDelete = await callMcp<ToolCallResultPayload>(
      13,
      "tools/call",
      { name: "delete_note", arguments: { id: createdNote.id } },
      otherUser.token,
    );
    expect(otherDelete.isError).toBe(true);

    const otherResourceRead = await callMcpRaw<ReadResourcePayload>(
      14,
      "resources/read",
      { uri: `note://${createdNote.id}` },
      otherUser.token,
    );
    expect(otherResourceRead.error).toBeDefined();

    // Admin user can still read and delete their own note.
    const fetched = await callMcp<ToolCallResultPayload>(
      15,
      "tools/call",
      { name: "get_note", arguments: { id: createdNote.id } },
      adminUser.token,
    );
    expect(fetched.isError).not.toBe(true);
    expect(fetched.structuredContent?.note).toEqual(createdNote);

    const deleted = await callMcp<ToolCallResultPayload>(
      16,
      "tools/call",
      { name: "delete_note", arguments: { id: createdNote.id } },
      adminUser.token,
    );
    expect(deleted.isError).not.toBe(true);
  });

  it("enforces company isolation, admin-only list_company_members, and live D1 role demotion/removal", async () => {
    const memberEmail = `member-${crypto.randomUUID().slice(0, 8)}@stockroom.test`;
    const memberAccount = await createSignedUpAccount(
      "Sana Member",
      memberEmail,
    );

    // Add memberAccount as a "member" of adminUser's company, and switch active org + mint token for adminUser's org.
    await env.AUTH_DB.prepare(
      'INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
    )
      .bind(
        crypto.randomUUID(),
        adminUser.orgId,
        memberAccount.userId,
        "member",
        new Date().toISOString(),
      )
      .run();

    await exports.default.fetch(`${BASE_URL}/api/auth/organization/set-active`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Cookie: memberAccount.cookie,
      },
      body: JSON.stringify({ organizationId: adminUser.orgId }),
    });
    const memberInAdminOrgToken = await mintOAuthTokenForSession(
      memberAccount.cookie,
    );

    // 1. Admin sees only their own company's members (never otherUser's company).
    const adminMembers = await callMcp<ToolCallResultPayload>(
      20,
      "tools/call",
      { name: "list_company_members", arguments: {} },
      adminUser.token,
    );
    expect(adminMembers.isError).not.toBe(true);
    const listedMembers = adminMembers.structuredContent?.members as Array<{
      userId: string;
      email: string;
      role: string;
    }>;
    expect(adminMembers.structuredContent?.organizationId).toBe(adminUser.orgId);
    expect(listedMembers.map((m) => m.email)).toEqual(
      expect.arrayContaining([adminUser.email, memberEmail]),
    );
    expect(listedMembers.map((m) => m.email)).not.toContain(otherUser.email);

    // 2. Member receives a clear 403-style error calling list_company_members.
    const memberCall = await callMcp<ToolCallResultPayload>(
      21,
      "tools/call",
      { name: "list_company_members", arguments: {} },
      memberInAdminOrgToken,
    );
    expect(memberCall.isError).toBe(true);
    expect(memberCall.content[0]?.text).toContain("403");

    // 3. Even inside the same company, memberAccount cannot read adminUser's notes.
    const adminNoteRes = await callMcp<ToolCallResultPayload>(
      22,
      "tools/call",
      {
        name: "create_note",
        arguments: {
          title: "Admin private note",
          body: "Should stay invisible to colleagues in same org.",
          category: "general",
        },
      },
      adminUser.token,
    );
    const adminNoteId = (adminNoteRes.structuredContent?.note as NoteRecord).id;
    const memberGetAdminNote = await callMcp<ToolCallResultPayload>(
      23,
      "tools/call",
      { name: "get_note", arguments: { id: adminNoteId } },
      memberInAdminOrgToken,
    );
    expect(memberGetAdminNote.isError).toBe(true);

    // 4. Promote -> demote -> remove in D1 takes effect immediately on the next request using the SAME token.
    await env.AUTH_DB.prepare(
      'UPDATE "member" SET "role" = ? WHERE "organizationId" = ? AND "userId" = ?',
    )
      .bind("admin", adminUser.orgId, memberAccount.userId)
      .run();

    const afterPromote = await callMcp<ToolCallResultPayload>(
      24,
      "tools/call",
      { name: "list_company_members", arguments: {} },
      memberInAdminOrgToken,
    );
    expect(afterPromote.isError).not.toBe(true);

    await env.AUTH_DB.prepare(
      'UPDATE "member" SET "role" = ? WHERE "organizationId" = ? AND "userId" = ?',
    )
      .bind("member", adminUser.orgId, memberAccount.userId)
      .run();

    const afterDemote = await callMcp<ToolCallResultPayload>(
      25,
      "tools/call",
      { name: "list_company_members", arguments: {} },
      memberInAdminOrgToken,
    );
    expect(afterDemote.isError).toBe(true);
    expect(afterDemote.content[0]?.text).toContain("403");

    await env.AUTH_DB.prepare(
      'DELETE FROM "member" WHERE "organizationId" = ? AND "userId" = ?',
    )
      .bind(adminUser.orgId, memberAccount.userId)
      .run();

    const afterRemoval = await exports.default.fetch(MCP_URL, {
      method: "POST",
      headers: buildMcpHeaders(
        "tools/call",
        { name: "list_notes", arguments: {} },
        memberInAdminOrgToken,
      ),
      body: buildMcpBody(26, "tools/call", { name: "list_notes", arguments: {} }),
    });
    expect(afterRemoval.status).toBe(403);
  });

  it("exposes scoped note://{id} resources and summarize_notes prompt", async () => {
    const created = await callMcp<ToolCallResultPayload>(
      51,
      "tools/call",
      {
        name: "create_note",
        arguments: {
          title: "Lahore Mart restock",
          body: "Requested 40 cartons of cooking oil for Tuesday delivery.",
          category: "follow_up",
          account: "Lahore Mart",
        },
      },
      adminUser.token,
    );
    const note = created.structuredContent?.note as NoteRecord;
    const expectedUri = `note://${note.id}`;

    const listed = await callMcp<ResourcesListPayload>(
      52,
      "resources/list",
      {},
      adminUser.token,
    );
    expect(listed.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          uri: expectedUri,
          name: "Lahore Mart restock",
          mimeType: "text/plain",
        }),
      ]),
    );

    const read = await callMcp<ReadResourcePayload>(
      53,
      "resources/read",
      { uri: expectedUri },
      adminUser.token,
    );
    expect(read.contents[0]?.text).toContain("Lahore Mart restock");

    const prompts = await callMcp<PromptsListPayload>(
      60,
      "prompts/list",
      {},
      adminUser.token,
    );
    expect(prompts.prompts.some((p) => p.name === "summarize_notes")).toBe(true);

    const promptRes = await callMcp<GetPromptPayload>(
      61,
      "prompts/get",
      { name: "summarize_notes", arguments: { tag: "pricing" } },
      adminUser.token,
    );
    expect(promptRes.messages[0]?.content.text).toContain("pricing");
  });

  it("emits notifications/resources/list_changed on create_note and delete_note", async () => {
    const { createMcpHandler } = await import("agents/mcp/server");
    const { createServer } = await import("../src/server");
    const handlerErrors: Error[] = [];
    const localHandler = createMcpHandler(
      () =>
        createServer(env, {
          auth: {
            userId: adminUser.userId,
            orgId: adminUser.orgId,
            role: "admin",
          },
          onResourcesChanged: () => localHandler.notify.resourcesChanged(),
        }),
      {
        onerror: (err) => handlerErrors.push(err),
      },
    );

    const listenParams = { notifications: { resourcesListChanged: true } };
    const listenResponse = await localHandler.fetch(
      new Request(MCP_URL, {
        method: "POST",
        headers: buildMcpHeaders(
          "subscriptions/listen",
          listenParams,
          adminUser.token,
          "text/event-stream",
        ),
        body: buildMcpBody(70, "subscriptions/listen", listenParams),
      }),
    );
    expect(listenResponse.status).toBe(200);

    const stream = createSseEventReader(listenResponse.body!);
    try {
      const ack = await stream.nextEvent();
      expect(ack.method).toBe("notifications/subscriptions/acknowledged");

      const createParams = {
        name: "create_note",
        arguments: {
          title: "Subscription test note",
          body: "Verify list_changed arrives over open stream.",
          category: "general",
        },
      };
      const createRes = await localHandler.fetch(
        new Request(MCP_URL, {
          method: "POST",
          headers: buildMcpHeaders("tools/call", createParams, adminUser.token),
          body: buildMcpBody(71, "tools/call", createParams),
        }),
      );
      expect(createRes.status).toBe(200);
      const createPayload = (await createRes.json()) as JsonRpcResponse<ToolCallResultPayload>;
      const createdNote = createPayload.result?.structuredContent?.note as NoteRecord;

      const createNotification = await stream.nextEvent();
      expect(createNotification.method).toBe(
        "notifications/resources/list_changed",
      );

      const deleteParams = {
        name: "delete_note",
        arguments: { id: createdNote.id },
      };
      const deleteRes = await localHandler.fetch(
        new Request(MCP_URL, {
          method: "POST",
          headers: buildMcpHeaders("tools/call", deleteParams, adminUser.token),
          body: buildMcpBody(72, "tools/call", deleteParams),
        }),
      );
      expect(deleteRes.status).toBe(200);

      const deleteNotification = await stream.nextEvent();
      expect(deleteNotification.method).toBe(
        "notifications/resources/list_changed",
      );
      expect(handlerErrors).toEqual([]);
    } finally {
      await stream.close();
    }
  });

  it("CIMD fetcher rejects redirects (301, 302, 303, 307, 308) and unsafe URLs, and passes 304 through", async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const fetcher = createCimdFetcher(
        async () =>
          new Response(null, {
            status,
            headers: { Location: "https://evil.example.com/client.json" },
          }),
      );
      await expect(
        fetcher("https://chatgpt.com/oauth/client.json"),
      ).rejects.toThrow(/redirect/i);
    }

    const unsafeFetcher = createCimdFetcher(
      async () => new Response("{}", { status: 200 }),
    );
    await expect(
      unsafeFetcher("http://chatgpt.com/oauth/client.json"),
    ).rejects.toThrow(/HTTPS/i);
    await expect(
      unsafeFetcher("https://127.0.0.1/oauth/client.json"),
    ).rejects.toThrow(/public-routable/i);

    const notModifiedFetcher = createCimdFetcher(
      async () =>
        new Response(null, {
          status: 304,
          headers: { ETag: '"abc123"' },
        }),
    );
    const res304 = await notModifiedFetcher(
      "https://chatgpt.com/oauth/client.json",
      {
        headers: { "If-None-Match": '"abc123"' },
      },
    );
    expect(res304.status).toBe(304);
    expect(res304.headers.get("etag")).toBe('"abc123"');
  });
});
