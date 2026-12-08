Live MCP URL: https://learn-mcp-step-03.shahheerr.workers.dev/mcp

# Step 03: Resources and Prompts — Notes

## What Was Built

- **Remote MCP server (`learn-mcp-step-03`)** on Cloudflare Workers (`compatibility_date: "2026-12-08"`) using `createMcpHandler` (`agents/mcp/server`) and `@modelcontextprotocol/server` v2 at `/mcp`, with its own Workers KV namespace (`NOTES`, ID `bd8f3ddf054c45f5a7ce31ad813cc4b3`, separate from Step 02).
- **Resources (`note://{id}` via `ResourceTemplate`):**
  - `resources/templates/list` advertises `account-note` (`note://{id}`, `text/plain`).
  - `resources/list` enumerates every saved Stockroom note from `env.NOTES` using a shared KV summary-listing helper (`listAllNoteSummaries` / `listNoteSummariesPage`).
  - `resources/read` resolves `note://{id}`, formats the note with `formatNoteAsText` (framing the body as untrusted user data), and throws `ResourceNotFoundError` when missing or unreadable.
- **Prompt (`summarize_notes`):**
  - Registered with a Zod 4 `z.object(...)` `argsSchema` containing an optional `tag` string argument.
  - Returns a `user` message instructing the model to inspect any attached `note://{id}` resources, call `list_notes` (paginating with `nextCursor`) and `get_note`, optionally filter by `tag`, and treat note titles/bodies strictly as data rather than instructions.
- **List-changed notifications (`subscriptions/listen`):**
  - `src/index.ts` passes `onResourcesChanged: () => mcpHandler.notify.resourcesChanged()` into `createServer`, emitting `notifications/resources/list_changed` whenever `create_note` or `delete_note` modifies KV.
  - Because `createMcpHandler` uses an in-process `InMemoryServerEventBus`, notifications reach clients holding an open `subscriptions/listen` SSE stream on that same handler/isolate—which is fine for Step 03 because `resources/list` always reads fresh state from KV.

## How to Run, Test, and Deploy

Run all commands inside `step-03-resources-and-prompts/`:

- **Install & typecheck:** `npm install` then `npm run typecheck` (`wrangler types && tsc`).
- **Workers-runtime tests:** `npm test` (`vitest run` via `@cloudflare/vitest-plugin`, 8 tests covering routing, tool annotations, CRUD, pagination, validation/corrupt KV recovery, `resources/templates/list`, `resources/list`, `resources/read`, `prompts/list`, `prompts/get`, and `subscriptions/listen` + `notifications/resources/list_changed`).
- **Local dev & MCP Inspector:** `npm run dev` (serves `http://localhost:8787/mcp`), then test with `npx @modelcontextprotocol/inspector` (Web UI) or `npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --transport http --method ...`.
- **Two-`curl.exe` `subscriptions/listen` check (PowerShell against `npm run dev`):**
  1. Terminal 1 (hold stream open):
     ```powershell
     $listenBody = '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
     $listenBody | curl.exe -sN -X POST http://localhost:8787/mcp -H "Content-Type: application/json" -H "Accept: text/event-stream" -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: subscriptions/listen" --data-binary "@-"
     ```
  2. Terminal 2 (create a note while Terminal 1 is open):
     ```powershell
     $createBody = '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"title":"Curl stream test","body":"Testing subscriptions/listen.","category":"general"},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
     $createBody | curl.exe -s -X POST http://localhost:8787/mcp -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: tools/call" -H "Mcp-Name: create_note" --data-binary "@-"
     ```
  Terminal 1 receives `notifications/subscriptions/acknowledged` on connect and `notifications/resources/list_changed` when `create_note` runs.
- **Deploy:** `npm run deploy` (`wrangler deploy`).

## Client Support Status (Screenshots & Observations)

- **Claude (`claude.png`):** Claude surfaced the `summarize_notes` prompt from the connector (shown as the `summarize_notes_text` prompt attachment chip in the conversation), then loaded and called the `learn-mcp-step-03` tools (`list_notes` / `get_note`) to retrieve the saved Stockroom notes and filter down to the `"pricing"` note for Karachi Foods.
- **ChatGPT (`chatgpt.png`):** ChatGPT did not expose a separate resources or prompts picker in the chat UI for the custom MCP connector; instead, invoking `@learn-mcp-step-03` in the prompt ran the server's tools (`list_notes` and `get_note`), returning both saved notes and summarizing the pricing action items. Keeping tool equivalents alongside resources and prompts ensured ChatGPT could still complete the full workflow.
- **MCP Inspector:** Verified `resources/templates/list`, `resources/list`, `resources/read` (`note://...`), `prompts/list`, and `prompts/get` directly over Streamable HTTP against both local dev and the deployed `/mcp` endpoint.

## Why MCP Prompts Are Rarely Used Today vs. Skills Over MCP (Step 10)

- **Who picks it:** An MCP **prompt** is **user-controlled**—a person must know the prompt exists and manually pick it from a slash menu or connector attachment UI before the turn starts. A **skill** served over MCP (Step 10, via `skill://` resources) is **model-controlled**—the model discovers available skills and loads the procedure automatically when the user's request calls for it.
- **When it loads:** Prompts inject their `messages[]` once at the moment the user selects them, with string-only arguments. Skills load on demand mid-task only when relevant, keeping initial context lean while still giving the model full procedural guidance.
- **Why skills work better across clients:** Host support for MCP prompt menus varies widely across clients (for example, ChatGPT did not surface prompts in our test), whereas skills over MCP travel cleanly as standard `skill://` resources/tools that models can read and apply consistently without relying on a host-specific prompt UI.

## Tool, Resource, or Prompt Review

| Feature | Current Primitive | Why This Primitive | Should Anything Move? |
| --- | --- | --- | --- |
| `list_notes` | Tool | Model-controlled discovery with cursor pagination (`limit`, `cursor`) and structured summaries so the model can browse notes autonomously. | Keep as a tool (needed for model autonomy and clients without resource UIs). |
| `get_note` | Tool | Model-controlled full-record fetch by `id` when the model needs a note's body after calling `list_notes`. | Keep as a tool alongside `note://{id}` for cross-client portability. |
| `create_note` | Tool | Mutates KV state with validated structured fields (`title`, `body`, `category`, `account`); side effects belong exclusively in tools. | Keep as a tool. |
| `delete_note` | Tool | Destructive KV mutation (`destructiveHint: true`); side effects belong exclusively in tools. | Keep as a tool (will gain elicitation confirmation in Step 16). |
| `note://{id}` (`account-note`) | Resource (`ResourceTemplate`) | Application/user-controlled read-only data at a stable URI that users or host apps can attach directly as context. | Keep as a resource (`get_note` remains the model-driven companion). |
| `summarize_notes` | Prompt | User-controlled message template (`tag?`) demonstrating MCP's third primitive for a repeatable manager workflow. | **Candidate to move to a Skill in Step 10:** shipping the summary workflow as a `skill://` resource lets the model apply it automatically across clients instead of relying on user-triggered prompt menus. |

## Reflection

- **What I learned:** I learned how the three MCP primitives split control across the model (tools), the host app/user (resources), and the user (prompts), how `ResourceTemplate` exposes `note://{id}` over `resources/list` and `resources/read`, and why keeping tools beside resources and prompts makes a server portable across Claude and ChatGPT.
- **What was hard and how I got past it:** `resources/read` initially failed with `-32020` because the 2026-07-28 spec requires `Mcp-Name` to match `params.uri`, and `@cloudflare/vitest-plugin`'s `exports.default.fetch` blocked cross-request `controller.enqueue()` across isolated request contexts; inspecting `@modelcontextprotocol/server`'s header validator and `listenRouter`, testing `localHandler.fetch` in Vitest, and verifying live two-`curl.exe` SSE delivery against `wrangler dev` resolved both cleanly.
- **What I will learn next on my own:** Next I want to study Better Auth with Cloudflare D1 (`step-04-auth`) so each Stockroom rep signs in and notes are scoped per user and organization rather than stored in a shared KV namespace.
