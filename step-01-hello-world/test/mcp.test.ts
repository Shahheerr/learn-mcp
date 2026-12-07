import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const MCP_PROTOCOL_VERSION = "2026-07-28";

interface JsonRpcSuccess<T = unknown> {
  jsonrpc: "2.0";
  id: number | string;
  result: T;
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
      readOnlyHint?: boolean;
      destructiveHint?: boolean;
    };
  }>;
}

async function callMcp<T>(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
): Promise<JsonRpcSuccess<T>> {
  const headers: Record<string, string> = {
    Host: "localhost",
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
    "Mcp-Method": method,
  };
  if (typeof params.name === "string") {
    headers["Mcp-Name"] = params.name;
  }

  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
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
    }),
  });

  if (response.status !== 200) {
    throw new Error(
      `Expected HTTP 200 from /mcp, got ${response.status}: ${await response.text()}`,
    );
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return (await response.json()) as JsonRpcSuccess<T>;
  }

  const sseText = await response.text();
  const dataLine = sseText
    .split("\n")
    .find((line) => line.startsWith("data: "));
  if (!dataLine) {
    throw new Error(`Unexpected MCP response: ${sseText}`);
  }
  return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcSuccess<T>;
}

describe("learn-mcp-step-01 MCP server", () => {
  it("returns 404 for routes outside /mcp", async () => {
    const rootResponse = await exports.default.fetch("http://localhost/");
    expect(rootResponse.status).toBe(404);

    const otherResponse = await exports.default.fetch("http://localhost/health");
    expect(otherResponse.status).toBe(404);
  });

  it("lists greet and get_time tools with read-only annotations", async () => {
    const payload = await callMcp<ToolsListPayload>(1, "tools/list");
    const toolNames = payload.result.tools.map((tool) => tool.name);

    expect(toolNames).toContain("greet");
    expect(toolNames).toContain("get_time");

    for (const tool of payload.result.tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
    }
  });

  it("handles 20 concurrent greet calls without mixing state across requests", async () => {
    const names = Array.from(
      { length: 20 },
      (_, index) => `Learner-${String(index + 1).padStart(2, "0")}`,
    );

    const responses = await Promise.all(
      names.map((name, index) =>
        callMcp<ToolCallResultPayload>(100 + index, "tools/call", {
          name: "greet",
          arguments: { name },
        }),
      ),
    );

    responses.forEach((response, index) => {
      const expectedName = names[index];
      const expectedGreeting = `Hello, ${expectedName}! Welcome to Stockroom's assistant.`;

      expect(response.result.isError).not.toBe(true);
      expect(response.result.content[0]?.text).toBe(expectedGreeting);
      expect(response.result.structuredContent).toEqual({
        greeting: expectedGreeting,
      });
    });
  });

  it("returns current time in UTC by default and in a valid IANA timezone", async () => {
    const utcResponse = await callMcp<ToolCallResultPayload>(200, "tools/call", {
      name: "get_time",
      arguments: {},
    });

    expect(utcResponse.result.isError).not.toBe(true);
    expect(utcResponse.result.structuredContent?.timezone).toBe("UTC");
    expect(typeof utcResponse.result.structuredContent?.iso).toBe("string");
    expect(typeof utcResponse.result.structuredContent?.formatted).toBe(
      "string",
    );

    const karachiResponse = await callMcp<ToolCallResultPayload>(
      201,
      "tools/call",
      {
        name: "get_time",
        arguments: { timezone: "Asia/Karachi" },
      },
    );

    expect(karachiResponse.result.isError).not.toBe(true);
    expect(karachiResponse.result.structuredContent?.timezone).toBe(
      "Asia/Karachi",
    );
    expect(typeof karachiResponse.result.structuredContent?.iso).toBe("string");
    expect(typeof karachiResponse.result.structuredContent?.formatted).toBe(
      "string",
    );
  });

  it("returns a recoverable isError result for an invalid IANA timezone", async () => {
    const errorResponse = await callMcp<ToolCallResultPayload>(
      300,
      "tools/call",
      {
        name: "get_time",
        arguments: { timezone: "Mars/Olympus_Mons" },
      },
    );

    expect(errorResponse.result.isError).toBe(true);
    expect(errorResponse.result.content[0]?.text).toContain("Invalid IANA timezone");
  });
});
