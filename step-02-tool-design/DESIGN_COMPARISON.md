# Tool Design Comparison: `do_note` vs. Stockroom Notes Toolset

This note compares the deliberately flawed example in [src/bad-tool-example.ts](src/bad-tool-example.ts) against the production notes tools in [src/server.ts](src/server.ts) (`list_notes`, `get_note`, `create_note`, `delete_note`).

## Side-by-side summary

| Dimension | Bad design (`do_note`) | Good design (`list_notes`, `get_note`, `create_note`, `delete_note`) |
| --- | --- | --- |
| **Tool granularity & safety** | One catch-all tool mixes reads, writes, and deletes via `action`. Hosts cannot tell a harmless read from a delete. | Separate tools per action so read tools (`readOnlyHint: true`) and destructive tools (`destructiveHint: true`) have distinct schemas and permission rules. |
| **Tool names (search keys)** | Vague `do_note` gives on-demand tool search little to match against words like "list", "save", or "delete". | Specific verb-noun names (`list_notes`, `get_note`, `create_note`, `delete_note`) match user phrasing directly. |
| **Descriptions (prompts)** | `"Handles notes."` omits return shape, required context, and sibling boundaries. | Each description states what the tool does, what it returns, and which sibling tool to call instead (disambiguation). |
| **Input schemas** | Optional `action`, untyped `payload` record, no length bounds or enum values. Models guess field names and pass invalid arguments. | Tight Zod 4 `z.object(...)` schemas with trimmed `.min()`/`.max()`, a `category` enum (`follow_up`, `pricing`, `support`, `general`), integer `limit` bounds, and `.describe()` on every field. |
| **Outputs & context budget** | Returns bare `"ok"` on create (no ID for follow-up calls) or raw JSON strings with no `outputSchema`. | Returns both `structuredContent` matching `outputSchema` and a concise human-readable `content[].text` summary, including generated IDs. `list_notes` returns paginated summaries without full bodies so long threads stay lean. |
| **Errors** | Throws `new Error("ERR_404")`, giving the model an opaque failure with no recovery path. | Returns `{ isError: true, content: [...] }` explaining what failed and what to call next (e.g., `list_notes` when an ID is missing or a cursor is invalid). |

## Why the well-designed tools get picked and called correctly more often

1. **Accurate tool selection:** Clear verb-noun names plus disambiguating descriptions let both on-demand tool search and the model distinguish reading a list (`list_notes`), reading one full note (`get_note`), saving (`create_note`), and removing (`delete_note`).
2. **Fewer malformed arguments:** Required fields, enums, and parameter `.describe()` hints constrain what the model sends before the handler even runs, avoiding trial-and-error calls.
3. **Self-healing failures:** When a user references a note that was deleted or mistypes an ID, the recoverable `isError` message tells the model to call `list_notes` rather than hallucinating or reporting that the server is down.
4. **Host-enforced guardrails:** Separating `readOnlyHint: true` from `destructiveHint: true` lets Claude and ChatGPT auto-approve safe reads while prompting the user before `delete_note` permanently removes data.
