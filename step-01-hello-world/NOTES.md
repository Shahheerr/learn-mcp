Live MCP URL: https://learn-mcp-step-01.shahheerr.workers.dev/mcp

# Step 01 Notes — Hello World Remote MCP Server

Minimal stateless remote MCP server (`learn-mcp-step-01`) built with TypeScript 7, Zod 4, `@modelcontextprotocol/server` v2 (`2.4.0`), and Cloudflare's `createMcpHandler` (`agents/mcp/server`), deployed to Cloudflare Workers over Streamable HTTP at `/mcp`.

## What was built

- **Stateless per-request MCP server** (`src/server.ts`, `src/index.ts`): creates `mcpHandler` once at module level and builds a fresh `McpServer` per request via `createServer()`, keeping zero request state in module scope.
- **`greet` tool**: takes a trimmed, non-empty `name` (max 100 chars) and returns a Stockroom-themed greeting in both `content` and `structuredContent`.
- **`get_time` tool**: takes an optional IANA `timezone` (defaults to `"UTC"`) and returns `{ timezone, iso, formatted }`, or a recoverable `isError: true` response if an invalid IANA timezone is passed.

## How to run locally

From `step-01-hello-world/`:

```bash
npm install
npm run dev
```

This starts the Worker locally at `http://127.0.0.1:8787` (MCP endpoint: `http://localhost:8787/mcp`).

To test with the MCP Inspector CLI in another terminal:

```bash
npx -y @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --transport http --method tools/list
npx -y @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --transport http --method tools/call --tool-name greet --tool-arg name=Stockroom
npx -y @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --transport http --method tools/call --tool-name get_time --tool-arg timezone=Asia/Karachi
```

Or launch the visual MCP Inspector Web UI:

```bash
npx @modelcontextprotocol/inspector --web --transport http --server-url http://localhost:8787/mcp --protocol-era auto
```

## How to test

Run Wrangler type generation + TypeScript 7 type-checking and the Cloudflare Workers runtime test suite (`@cloudflare/vitest-plugin` + Vitest, including 20 concurrent `greet` calls):

```bash
npm run typecheck
npm test
```

## How to deploy

Log in with `npx wrangler login` (if not already authenticated), then deploy from `step-01-hello-world/`:

```bash
npm run deploy
```

Live endpoint: `https://learn-mcp-step-01.shahheerr.workers.dev/mcp`

## Reflection

- **What I learned:** How to build and deploy a stateless Streamable HTTP remote MCP server on Cloudflare Workers using `createMcpHandler` (`agents/mcp/server`), MCP SDK v2 (`@modelcontextprotocol/server`), and a per-request `McpServer` factory validated with Zod 4 and Workers runtime concurrency tests.
- **What was hard and how I got past it:** Completing Wrangler OAuth login before the local callback timed out and hitting an initial `SSL alert number 40` right after registering `shahheerr.workers.dev`; running a fresh `wrangler login` flow and waiting briefly for Cloudflare edge SSL propagation resolved both, after which the server worked in both Claude and ChatGPT.
- **What I will learn next on my own:** How Workers KV stores shared state across stateless requests and how to design clear, non-overlapping CRUD tool schemas and annotations in Step 02.
