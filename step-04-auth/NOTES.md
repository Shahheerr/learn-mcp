Live MCP URL: https://learn-mcp-step-04.shahheerr.workers.dev/mcp
Project Defence: Deferred at the learner's request. Milestone 1 is not submission-complete until the required recording and link are added.

## What Was Built

Protected the Stockroom notes MCP server with OAuth 2.1, Better Auth, and Cloudflare D1 so every tool and resource call runs as an authenticated user inside a specific company (tenant) with a live role:

- **Better Auth + Cloudflare D1 (`src/auth.ts`, `migrations/0001_auth.sql`):**
  - Connected Better Auth to the dedicated `learn-mcp-step-04-auth` D1 database (`AUTH_DB` binding) via `Kysely` and `D1Dialect` (`type: "sqlite"`, `transaction: false`), with email/password authentication enabled.
  - Configured `jwt()`, `mcp()` (the OAuth 2.1 authorization server for `${baseURL}/mcp`, keeping Dynamic Client Registration enabled only as the fallback for older clients), `cimd()` (`metadataProfile: "mcp-2026-07-28"` using a Workers-safe `createCimdFetcher`), and `organization()` (`creatorRole: "admin"`).
  - Added `databaseHooks` (`user.create.after` and `session.create.before`) so first sign-up/sign-in automatically creates a personal company with the `admin` role and sets `activeOrganizationId` on the session.
- **Auth UI & Discovery Routes (`src/pages.ts`, `src/index.ts`):**
  - Built `/sign-in` (email/password sign-in and account creation), `/select-company` (updates `activeOrganizationId` for multi-company users and resumes via `/api/auth/oauth2/continue`), and `/consent` (shows client name/ID, requested scopes, and selected company/role with Approve/Deny via `/api/auth/oauth2/consent`).
  - Exposed RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp`) and RFC 8414 Authorization Server Metadata (`/.well-known/oauth-authorization-server` and `/.well-known/oauth-authorization-server/api/auth`), advertising `client_id_metadata_document_supported: true` and fallback `registration_endpoint`.
- **Protected `/mcp` Gate & Live D1 Membership Lookup (`src/index.ts`):**
  - Enforced `requireMcpAuth` on `/mcp` (allowing `OPTIONS` preflight through cleanly) and passed verified `{ userId, orgId, role }` per request via `authInfo` into `createMcpHandler` / `createServer`.
  - Re-checked the caller's live membership and role in D1's `member` table (`lookupCompanyMembership`) on every `/mcp` call, failing closed with HTTP `403` if membership was removed.
- **Tenant-Scoped KV Notes & `list_company_members` (`src/server.ts`):**
  - Scoped all Workers KV keys and prefixes to `org:<orgId>:user:<userId>:note:<noteId>` across `list_notes`, `get_note`, `create_note`, `delete_note`, `note://{id}` resources, and `summarize_notes`.
  - Added the admin-only `list_company_members` tool, which checks `auth.role === "admin"` on every call, returns a `403`-style `isError: true` response to `member` callers, and queries D1 `member` joined with `user` strictly filtered by `organizationId = auth.orgId`.

## How to Run, Test, and Deploy

From `step-04-auth/`:

Copy `.dev.vars.example` to the ignored `.dev.vars`, generate a fresh local `BETTER_AUTH_SECRET`, and keep the local `BETTER_AUTH_URL` at `http://localhost:8787`. Never paste production secrets into notes or command arguments.

- **Local setup & tests:**
  1. `npm install`
  2. `npx wrangler d1 migrations apply learn-mcp-step-04-auth --local`
  3. `npm run typecheck` (`wrangler types && tsc`)
  4. `npm test` (`vitest run` in `workerd` — 10/10 tests pass)
  5. `npm run dev` (`wrangler dev` at `http://localhost:8787`)
- **Production deploy:**
  1. `npx wrangler d1 migrations apply learn-mcp-step-04-auth --remote`
  2. `npx wrangler secret put BETTER_AUTH_SECRET` and `npx wrangler secret put BETTER_AUTH_URL` (`https://learn-mcp-step-04.shahheerr.workers.dev`)
  3. `npm run deploy`

These deployment commands are instructions, not actions performed in this final review. The production URL secret is the origin above, without `/mcp`; use a separately generated production auth secret. For local protocol inspection, run MCP Inspector against `http://localhost:8787/mcp` with authentication.

## Client Testing & Screenshots

- **`claude.png` (Claude):** Shows successful Step 04 tool calls to create "Karachi Foods Follow-up" with "Confirm Q4 rice order pricing", list that saved note, and list company members. The result shows one member with the admin role and a company ID.
- **`chatgpt.png` (ChatGPT):** Shows the same Karachi Foods note in `list_notes`, creation of "Lahore Traders Quote" with "Send wholesale tier sheet" (Pricing / Lahore Traders), and `list_company_members` returning one admin and zero regular members. The matching company and note evidence supports use of the same account across clients.
- **Screenshot privacy review:** Neither image visibly exposes passwords, auth secrets, bearer tokens, OAuth codes, or other sensitive credentials. Both show a display name, a test-domain email address, company/note identifiers, and fictional Stockroom sales data; ChatGPT also shows timestamps. These are visible account metadata, not secret credentials. No additional sensitive personal information was observed. The images were inspected and left unchanged.
- **Evidence limit:** The screenshots show authenticated tool use after connection, not the OAuth sign-in/consent screens or a second user's denied access. OAuth and isolation behavior are supported by the implementation and automated tests, rather than inferred solely from these images. A fresh direct live `/mcp` request was blocked by the review environment's socket permissions, so current remote reachability was not independently verified.

## Security Review Summary

- **Token & audience validation:** `requireMcpAuth` validates the JWT signature against Better Auth's JWKS, issuer, expiry, and RFC 8707 `aud` (`${baseURL}/mcp`), and requires the `azp` claim. Missing, invalid, or wrong-audience tokens receive `401` with `WWW-Authenticate: Bearer resource_metadata="..."`. The wrong-audience test includes a token signed with the server's actual test JWK, isolating the audience check from signature failure.
- **CIMD fetcher safety (`createCimdFetcher`):** Enforces `GET`/`HEAD`, `https:`, no credentials/fragments, `isPublicRoutableHost`, and `redirect: "manual"`. Rejects `301`, `302`, `303`, `307`, and `308` redirects while passing `304 Not Modified` through for `If-None-Match` revalidation (all verified by unit tests).
- **Live RBAC & tenant isolation:** `userId` (`claims.sub`) and `orgId` (`claims.org_id`) come only from the verified token, never from tool arguments or client headers. Live membership/role is re-queried in D1 on every `/mcp` call, and Vitest verifies immediate promotion, demotion (`403`), and removal (`403`) without waiting for token expiry.
- **KV & input isolation:** Every KV key uses `org:<orgId>:user:<userId>:note:<noteId>` and note IDs reject `:`, `/`, and `..`, preventing cross-user or cross-company reads even if a `noteId` is guessed.
- **Web & secret hygiene:** HTML templates escape all dynamic values (`escapeHtml`) and send `Cache-Control: no-store`. Better Auth enforces `Origin` CSRF checks on cookie-authenticated POST routes (with loopback `trustedOrigins` enabled only for local dev). `.dev.vars` is gitignored, and production secrets are stored via `wrangler secret put`.

## Enterprise-Managed Authorization & `@better-auth/sso` Note

Live Okta/Entra SSO (`@better-auth/sso`) was skipped for this step. This optional plugin is not installed or configured, and Enterprise-Managed Authorization / ID-JAG exchange is not implemented or claimed as tested here.

- **How `@better-auth/sso` fits:** `@better-auth/sso` plugs into the `/sign-in` phase of the connector's OAuth flow so an enterprise employee signs in with their company's OIDC or SAML identity provider instead of a local password. SSO proves *who* the user is; our Better Auth `organization` membership and server-side RBAC in D1 still control which company they access and which tools (`list_company_members`) they may run.
- **How Enterprise-Managed Authorization differs:** In this build, Better Auth handles user sign-in and consent. CIMD identifies the OAuth client through its metadata document; DCR registers a client as a fallback. Neither mechanism decides which employees may access the connector. Enterprise-Managed Authorization moves that access policy to the enterprise IdP: the client obtains an Identity Assertion JWT Authorization Grant (ID-JAG) and exchanges it at the MCP authorization server for an access token. An implementation would need trusted IdP keys, issuer/audience/expiry validation, replay protection and policy checks, safe subject-to-user/company mapping (email linking only under a verified policy), and issuance of our own audience-bound token. Local D1 membership and tool authorization must still apply. Adding SSO alone does not implement this exchange; Better Auth ID-JAG support has not been established by this review.

Official references checked for this comparison: [Better Auth SSO](https://better-auth.com/docs/plugins/sso) and [MCP Enterprise-Managed Authorization](https://modelcontextprotocol.io/extensions/auth/enterprise-managed-authorization).

## Final Review & Check Results

- `git diff -- step-04-auth/README.md` and the staged README diff: empty; the bootcamp README is untouched.
- `git status -s`: Step 04 source/config, migrations, tests, screenshots and NOTES.md are untracked learner work awaiting manual review and commit.
- `git ls-files` found no tracked `.dev.vars`, `.wrangler/`, or `node_modules/` paths; `git check-ignore -v` confirmed all three Step 04 paths are ignored. `.dev.vars.example` contains placeholders only. Local secret values were not opened for this review.
- `npm run typecheck`: passed (exit 0), including Wrangler-generated types and TypeScript 7 strict checking. An initial Wrangler log write hit EPERM outside the writable workspace; rerunning with `WRANGLER_LOG_PATH` in the temporary directory passed cleanly, without a source change.
- `npm test`: 10/10 passed in one test file using Cloudflare's Vitest plugin and `workerd`. Coverage includes browser OAuth continuation, discovery, missing/invalid/wrong-audience JWT rejection, tool metadata, note CRUD/user isolation, company isolation/admin RBAC/live promotion-demotion-removal, resources/prompts, resource notifications, and CIMD redirect/304 behavior.
- Security statements above combine source inspection with those tests. CSRF/Origin and escaping were inspected; there is no separate exhaustive CSRF/XSS test suite in these ten tests.
- No deploy, remote migration, secret update, commit, tag, or push was performed in this review. Fork sync, pushed evidence, tag and form submission remain learner actions.

### Provisional Grade

Reviewed against AGENTS.md, this step's README, and the 10-point rubric in SUBMITTING.md. This is a local review estimate, subject to live grading and the learner's explanation.

| Criterion | Points | Evidence / limitation |
| --- | --- | --- |
| Works in Claude | 2/2 | Screenshot shows create/list/member tools succeeding. |
| Works in ChatGPT | 2/2 | Screenshot shows the same tools and shared account data. |
| Builds what Step 04 asks | 2/2 | Better Auth + D1, OAuth, companies, roles, KV scoping and admin tool are present; optional live SSO skipped. |
| Design and code quality | 0.5/1 | Strict TypeScript, Zod objects, structured results and stateless request context; member lists and resource/prompt note enumeration remain unbounded. |
| Security and tenant isolation | 2/2 | JWT gate, live D1 checks, scoped KV and passing isolation tests; screenshots contain no visible credentials. |
| NOTES.md | 1/1 | Live URL, implementation/run/security evidence, limitations and three reflection lines. |
| **Technical score** | **9.5/10** | **Provisionally ready for learner review; fresh live reachability remains unverified.** |

**Submission status: incomplete.** The Milestone 1 defence is a required pass/fail gate, deferred at the learner's request; a high technical score does not waive it. Commit/tag/push/form evidence is also pending. The screenshots do not show the sign-in flow itself. Further hardening should bound member/resource/prompt output and add explicit destructive-action confirmation for `delete_note`; annotations alone do not enforce confirmation. No source changes were made as part of this notes/review task.

## Reflection

- **What I learned:** How MCP's `401` `WWW-Authenticate` `resource_metadata` challenge, RFC 9728/8414 discovery, CIMD, Better Auth's `mcp()` + `organization()` plugins, and per-request D1 role re-checks fit together to isolate multi-tenant tools and KV keys without trusting model inputs.
- **What was hard and how I got past it:** Embedded desktop webviews and `workerd` required several subtle fixes—sending explicit `Accept: application/json` on `/sign-in`, `/select-company`, and `/consent` fetches so Better Auth's `handleRedirect` always returns `{ redirect: true, url }`, guarding `/select-company` when opened without `oauth_query`, adding local loopback `trustedOrigins`, and decrypting `JSON.parse(jwkRow.privateKey)` with `authCtx.secretConfig` in Vitest to test same-key wrong-audience JWT replay rejection.
- **What I will learn next on my own:** Moving business data from KV into Neon Postgres in Step 05, designing normalized relational tables (1NF–3NF), and preparing for Hyperdrive and Postgres row-level security in Step 06.
