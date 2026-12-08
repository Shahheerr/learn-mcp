import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Deliberately poorly designed tool example for Step 02 comparison ONLY.
 * Do NOT register this in src/server.ts or expose it on /mcp.
 *
 * Anti-patterns demonstrated:
 * 1. Vague name ("do_note") that matches search queries poorly and hides side effects.
 * 2. Minimal description that gives no guidance on when to use or avoid the tool.
 * 3. Combines read and destructive delete actions in one tool so annotations cannot distinguish them.
 * 4. Loose schema with optional untyped fields and no length/enum constraints.
 * 5. Missing outputSchema, structuredContent, and tool annotations.
 * 6. Throws an opaque exception instead of returning a recoverable isError result.
 */
export function registerBadNoteToolExample(server: McpServer, env: Env): void {
  server.registerTool(
    "do_note",
    {
      description: "Handles notes.",
      inputSchema: z.object({
        action: z.string().optional(),
        id: z.string().optional(),
        payload: z.record(z.string(), z.unknown()).optional(),
      }),
    },
    async ({ action, id, payload }) => {
      if (action === "get") {
        const value = await env.NOTES.get(`note:${id ?? ""}`);
        if (!value) {
          throw new Error("ERR_404");
        }
        return {
          content: [{ type: "text", text: value }],
        };
      }

      if (action === "delete") {
        await env.NOTES.delete(`note:${id ?? ""}`);
        return {
          content: [{ type: "text", text: "ok" }],
        };
      }

      const generatedId = String(Date.now());
      await env.NOTES.put(`note:${generatedId}`, JSON.stringify(payload ?? {}));
      return {
        content: [{ type: "text", text: "ok" }],
      };
    },
  );
}
