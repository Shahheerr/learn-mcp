Live MCP URL: https://learn-mcp-step-02.shahheerr.workers.dev/mcp

# Step 02 Notes — Designing Good Tools & Workers KV Notes Server

Remote MCP server (`learn-mcp-step-02`) refactored into Stockroom's account notes toolset backed by Cloudflare Workers KV (`NOTES`), built with TypeScript 7, Zod 4, `@modelcontextprotocol/server` v2 (`2.4.0`), and Cloudflare's stateless `createMcpHandler` (`agents/mcp/server`).

## What was built

- **Per-request stateless handler (`src/index.ts`, `src/server.ts`):** `createMcpHandler(() => createServer(env))` is instantiated once at module scope, passing Cloudflare's per-request `env` proxy from `cloudflare:workers` into a fresh `McpServer` per request with zero module-level request or binding state.
- **Workers KV persistence (`wrangler.jsonc`, `NOTES` binding):** Notes are stored under `note:<id>` keys with summary metadata instead of in Worker memory. Storing notes in a module-level `Map` would fail online because Cloudflare runs multiple Worker isolates across edge locations and recycles isolates between requests; Workers KV shares state across every Worker copy (with eventual consistency of up to a minute for global propagation).
- **Four Stockroom notes tools (`src/server.ts`):**
  - `list_notes` (`readOnlyHint: true`, `destructiveHint: false`): returns paginated summaries (`id`, `title`, `category`, `account`, `createdAt`, `hasMore`, `nextCursor`) without full bodies so long conversations stay lean.
  - `get_note` (`readOnlyHint: true`, `destructiveHint: false`): fetches a single full note (`body` included) by `id`.
  - `create_note` (`readOnlyHint: false`, `destructiveHint: false`): validates `title`, `body`, `category` enum (`follow_up`, `pricing`, `support`, `general`), and optional `account` via Zod 4 `z.object(...)` schemas, saving to KV and returning both `structuredContent` and a short text summary.
  - `delete_note` (`readOnlyHint: false`, `destructiveHint: true`): checks KV for existence and permanently deletes a note by `id`, giving hosts a destructive-action signal for user confirmation prompts.
- **Recoverable errors:** Missing note IDs, invalid pagination cursors, and unreadable KV entries return `{ isError: true, content: [...] }` messages guiding the model to call `list_notes` rather than throwing opaque exceptions.
- **Bad vs. good design comparison (`src/bad-tool-example.ts`, `DESIGN_COMPARISON.md`):** Demonstrates an unregistered anti-pattern (`do_note` combining actions, loose schema, vague description, no annotations, opaque `throw`) and explains why the four focused tools are selected and called reliably.

## How to run, test, and deploy

From `step-02-tool-design/`:

- **Run locally:**
  ```bash
  npm install
  npm run dev
  ```
  Serves `/mcp` at `http://localhost:8787/mcp`.

- **Typecheck & Workers runtime tests (`wrangler types && tsc`, Vitest + `@cloudflare/vitest-plugin`):**
  ```bash
  npm run typecheck
  npm test
  ```

- **Verify with MCP Inspector CLI:**
  ```bash
  npx -y @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --method tools/list --strict
  npx -y @modelcontextprotocol/inspector --cli https://learn-mcp-step-02.shahheerr.workers.dev/mcp --method tools/list
  ```

- **Deploy:**
  ```bash
  npx wrangler kv namespace create NOTES   # only needed once to provision the KV namespace
  npm run deploy
  ```

## Reflection

- **What I learned:** Tool names, opening description phrases, tight Zod 4 schemas, annotations (`readOnlyHint` / `destructiveHint`), paginated summaries, and recoverable `isError` responses directly control whether models pick the right tool and recover cleanly from mistakes.
- **What was hard and how I got past it:** Checking `agents/mcp/server`'s `createMcpHandler` implementation showed its factory does not receive `env` directly, so passing Cloudflare's per-request `env` from `cloudflare:workers` into `createServer(env)` kept module scope stateless while still exposing `env.NOTES` cleanly.
- **What I will learn next on my own:** How MCP Resources and Prompts complement Tools as the other two server primitives in Step 03, and how to design URIs and prompt arguments cleanly.
