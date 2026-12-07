import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const greetInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name must not be empty.")
    .max(100, "Name must be 100 characters or fewer.")
    .describe("The person's name to greet."),
});

const greetOutputSchema = z.object({
  greeting: z.string().describe("Friendly Stockroom greeting message."),
});

const getTimeInputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1, "Timezone must not be empty when provided.")
    .max(64, "Timezone identifier must be 64 characters or fewer.")
    .optional()
    .describe(
      "Optional IANA timezone identifier (for example 'UTC', 'America/New_York', or 'Asia/Karachi'). Defaults to 'UTC'.",
    ),
});

const getTimeOutputSchema = z.object({
  timezone: z.string().describe("Resolved IANA timezone identifier."),
  iso: z.string().describe("Current UTC timestamp in ISO 8601 format."),
  formatted: z
    .string()
    .describe("Human-readable current date and time in the resolved timezone."),
});

/**
 * Creates a fresh stateless McpServer instance for a single MCP request.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet User",
      description:
        "Return a friendly Stockroom-themed greeting for a person by name. Use this when asked to greet or welcome someone, not for checking the current time.",
      inputSchema: greetInputSchema,
      outputSchema: greetOutputSchema,
      annotations: {
        title: "Greet User",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's assistant.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get Current Time",
      description:
        "Return the current date and time in UTC or a requested IANA timezone (such as 'America/New_York' or 'Asia/Karachi'). Use this for time or timezone questions, not for greetings.",
      inputSchema: getTimeInputSchema,
      outputSchema: getTimeOutputSchema,
      annotations: {
        title: "Get Current Time",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const requestedTimezone = timezone ?? "UTC";

      let formatter: Intl.DateTimeFormat;
      try {
        formatter = new Intl.DateTimeFormat("en-US", {
          timeZone: requestedTimezone,
          dateStyle: "full",
          timeStyle: "long",
        });
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid IANA timezone "${requestedTimezone}". Use a valid IANA timezone such as "UTC", "America/New_York", or "Asia/Karachi".`,
            },
          ],
        };
      }

      const now = new Date();
      const iso = now.toISOString();
      const formatted = formatter.format(now);
      const resolvedTimezone = formatter.resolvedOptions().timeZone;
      const result = {
        timezone: resolvedTimezone,
        iso,
        formatted,
      };

      return {
        content: [
          {
            type: "text",
            text: `Current time in ${resolvedTimezone}: ${formatted} (${iso})`,
          },
        ],
        structuredContent: result,
      };
    },
  );

  return server;
}
