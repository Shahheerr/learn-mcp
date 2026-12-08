import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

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

interface ResourceTemplatesListPayload {
  resourceTemplates: Array<{
    name: string;
    uriTemplate: string;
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

function buildMcpHeaders(
  method: string,
  params: Record<string, unknown>,
  accept = "application/json, text/event-stream",
): Record<string, string> {
  const headers: Record<string, string> = {
    Host: "localhost",
    "Content-Type": "application/json",
    Accept: accept,
    "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
    "Mcp-Method": method,
  };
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
): Promise<JsonRpcResponse<T>> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: buildMcpHeaders(method, params),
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
): Promise<T> {
  const payload = await callMcpRaw<T>(id, method, params);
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

describe("learn-mcp-step-03 MCP server", () => {
  it("returns 404 for routes outside /mcp", async () => {
    const rootResponse = await exports.default.fetch("http://localhost/");
    expect(rootResponse.status).toBe(404);

    const otherResponse = await exports.default.fetch("http://localhost/health");
    expect(otherResponse.status).toBe(404);
  });

  it("lists only the four Stockroom notes tools with accurate annotations", async () => {
    const result = await callMcp<ToolsListPayload>(1, "tools/list");
    const byName = new Map(result.tools.map((tool) => [tool.name, tool]));

    expect([...byName.keys()].sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_notes",
    ]);

    expect(byName.get("list_notes")?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    expect(byName.get("get_note")?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    expect(byName.get("create_note")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
    });
    expect(byName.get("delete_note")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
  });

  it("supports create_note -> list_notes -> get_note -> delete_note -> recoverable get_note error", async () => {
    const created = await callMcp<ToolCallResultPayload>(10, "tools/call", {
      name: "create_note",
      arguments: {
        title: "Karachi Foods price list",
        body: "Called Ali at Karachi Foods; wants updated wholesale price list on Friday.",
        category: "pricing",
        account: "Karachi Foods",
      },
    });

    expect(created.isError).not.toBe(true);
    const createdNote = created.structuredContent?.note as NoteRecord;
    expect(createdNote.id).toMatch(/^note_/);
    expect(createdNote.title).toBe("Karachi Foods price list");
    expect(createdNote.category).toBe("pricing");
    expect(createdNote.account).toBe("Karachi Foods");
    expect(created.content[0]?.text).toContain(createdNote.id);

    const listed = await callMcp<ToolCallResultPayload>(11, "tools/call", {
      name: "list_notes",
      arguments: {},
    });
    expect(listed.isError).not.toBe(true);
    const summaries = listed.structuredContent?.notes as Array<Record<string, unknown>>;
    const matched = summaries.find((item) => item.id === createdNote.id);
    expect(matched).toBeDefined();
    expect(matched?.title).toBe("Karachi Foods price list");
    expect(matched?.body).toBeUndefined();

    const fetched = await callMcp<ToolCallResultPayload>(12, "tools/call", {
      name: "get_note",
      arguments: { id: createdNote.id },
    });
    expect(fetched.isError).not.toBe(true);
    expect(fetched.structuredContent?.note).toEqual(createdNote);
    expect(fetched.content[0]?.text).toContain("wants updated wholesale price list on Friday");

    const deleted = await callMcp<ToolCallResultPayload>(13, "tools/call", {
      name: "delete_note",
      arguments: { id: createdNote.id },
    });
    expect(deleted.isError).not.toBe(true);
    expect(deleted.structuredContent).toEqual({
      deleted: true,
      id: createdNote.id,
      title: "Karachi Foods price list",
    });

    const afterDelete = await callMcp<ToolCallResultPayload>(14, "tools/call", {
      name: "get_note",
      arguments: { id: createdNote.id },
    });
    expect(afterDelete.isError).toBe(true);
    expect(afterDelete.content[0]?.text).toContain("list_notes");

    const deleteMissing = await callMcp<ToolCallResultPayload>(15, "tools/call", {
      name: "delete_note",
      arguments: { id: createdNote.id },
    });
    expect(deleteMissing.isError).toBe(true);
    expect(deleteMissing.content[0]?.text).toContain("list_notes");
  });

  it("paginates list_notes with limit and cursor", async () => {
    const createdIds: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const res = await callMcp<ToolCallResultPayload>(20 + i, "tools/call", {
        name: "create_note",
        arguments: {
          title: `Follow-up ${i}`,
          body: `Check order status #${i}`,
          category: "follow_up",
        },
      });
      createdIds.push((res.structuredContent?.note as NoteRecord).id);
    }

    const page1 = await callMcp<ToolCallResultPayload>(30, "tools/call", {
      name: "list_notes",
      arguments: { limit: 2 },
    });
    expect(page1.isError).not.toBe(true);
    const page1Notes = page1.structuredContent?.notes as NoteSummary[];
    expect(page1Notes).toHaveLength(2);
    expect(page1.structuredContent?.hasMore).toBe(true);
    expect(typeof page1.structuredContent?.nextCursor).toBe("string");

    const page2 = await callMcp<ToolCallResultPayload>(31, "tools/call", {
      name: "list_notes",
      arguments: {
        limit: 2,
        cursor: page1.structuredContent?.nextCursor,
      },
    });
    expect(page2.isError).not.toBe(true);
    const page2Notes = page2.structuredContent?.notes as NoteSummary[];
    expect(page2Notes.length).toBeGreaterThanOrEqual(1);
    expect(page2.structuredContent?.hasMore).toBe(false);
    expect(page2.structuredContent?.nextCursor).toBeNull();

    const allReturnedIds = [...page1Notes, ...page2Notes].map((n) => n.id);
    for (const id of createdIds) {
      expect(allReturnedIds).toContain(id);
    }
  });

  it("rejects invalid inputs and recovers cleanly from corrupted KV records", async () => {
    const invalidCategory = await callMcpRaw<ToolCallResultPayload>(40, "tools/call", {
      name: "create_note",
      arguments: {
        title: "Bad category",
        body: "Should not save",
        category: "urgent_unknown",
      },
    });
    expect(
      Boolean(invalidCategory.error) || invalidCategory.result?.isError === true,
    ).toBe(true);

    const invalidLimit = await callMcpRaw<ToolCallResultPayload>(41, "tools/call", {
      name: "list_notes",
      arguments: { limit: 0 },
    });
    expect(
      Boolean(invalidLimit.error) || invalidLimit.result?.isError === true,
    ).toBe(true);

    await env.NOTES.put("note:note_corrupt", "{not valid json");
    const corruptResult = await callMcp<ToolCallResultPayload>(42, "tools/call", {
      name: "get_note",
      arguments: { id: "note_corrupt" },
    });
    expect(corruptResult.isError).toBe(true);
    expect(corruptResult.content[0]?.text).toContain("list_notes");
  });

  it("exposes note://{id} resource template, lists notes as resources, and reads or rejects missing IDs", async () => {
    const templates = await callMcp<ResourceTemplatesListPayload>(
      50,
      "resources/templates/list",
    );
    expect(templates.resourceTemplates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "account-note",
          uriTemplate: "note://{id}",
          mimeType: "text/plain",
        }),
      ]),
    );

    const created = await callMcp<ToolCallResultPayload>(51, "tools/call", {
      name: "create_note",
      arguments: {
        title: "Lahore Mart restock",
        body: "Requested 40 cartons of cooking oil for Tuesday delivery.",
        category: "follow_up",
        account: "Lahore Mart",
      },
    });
    const note = created.structuredContent?.note as NoteRecord;
    const expectedUri = `note://${note.id}`;

    const listed = await callMcp<ResourcesListPayload>(52, "resources/list");
    expect(listed.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          uri: expectedUri,
          name: "Lahore Mart restock",
          mimeType: "text/plain",
        }),
      ]),
    );

    const read = await callMcp<ReadResourcePayload>(53, "resources/read", {
      uri: expectedUri,
    });
    expect(read.contents).toHaveLength(1);
    expect(read.contents[0]).toMatchObject({
      uri: expectedUri,
      mimeType: "text/plain",
    });
    expect(read.contents[0]?.text).toContain("Lahore Mart restock");
    expect(read.contents[0]?.text).toContain(
      "Requested 40 cartons of cooking oil for Tuesday delivery.",
    );

    await callMcp<ToolCallResultPayload>(54, "tools/call", {
      name: "delete_note",
      arguments: { id: note.id },
    });

    const missing = await callMcpRaw<ReadResourcePayload>(55, "resources/read", {
      uri: expectedUri,
    });
    expect(missing.error).toBeDefined();
  });

  it("exposes summarize_notes prompt and builds messages with and without tag", async () => {
    const prompts = await callMcp<PromptsListPayload>(60, "prompts/list");
    const summarize = prompts.prompts.find((p) => p.name === "summarize_notes");
    expect(summarize).toBeDefined();
    expect(summarize?.arguments).toEqual([
      expect.objectContaining({
        name: "tag",
        required: false,
      }),
    ]);

    const withoutTag = await callMcp<GetPromptPayload>(61, "prompts/get", {
      name: "summarize_notes",
    });
    expect(withoutTag.messages).toHaveLength(1);
    expect(withoutTag.messages[0]?.role).toBe("user");
    expect(withoutTag.messages[0]?.content.text).toContain("list_notes");
    expect(withoutTag.messages[0]?.content.text).toContain("note://{id}");
    expect(withoutTag.messages[0]?.content.text).toContain("untrusted user data");

    const withTag = await callMcp<GetPromptPayload>(62, "prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "pricing" },
    });
    expect(withTag.messages).toHaveLength(1);
    expect(withTag.messages[0]?.content.text).toContain("pricing");
    expect(withTag.messages[0]?.content.text).toContain("list_notes");
    expect(withTag.messages[0]?.content.text).toContain("note://{id}");
  });

  it("acknowledges subscriptions/listen on /mcp and emits notifications/resources/list_changed on create_note and delete_note", async () => {
    const listenParams = {
      notifications: {
        resourcesListChanged: true,
      },
    };
    const workerListenResponse = await exports.default.fetch(
      "http://localhost/mcp",
      {
        method: "POST",
        headers: buildMcpHeaders(
          "subscriptions/listen",
          listenParams,
          "text/event-stream",
        ),
        body: buildMcpBody(69, "subscriptions/listen", listenParams),
      },
    );
    expect(workerListenResponse.status).toBe(200);
    expect(workerListenResponse.headers.get("content-type")).toContain(
      "text/event-stream",
    );
    const workerStream = createSseEventReader(workerListenResponse.body!);
    try {
      const workerAck = await workerStream.nextEvent();
      expect(workerAck.method).toBe("notifications/subscriptions/acknowledged");
      expect(workerAck.params?.notifications).toEqual({
        resourcesListChanged: true,
      });
    } finally {
      await workerStream.close();
    }

    // In workerd, cross-request controller.enqueue() across separate exports.default.fetch
    // contexts throws "Cannot perform I/O on behalf of a different request". Calling
    // localHandler.fetch within the test context exercises the exact same handler + bus.
    const { createMcpHandler } = await import("agents/mcp/server");
    const { createServer } = await import("../src/server");
    const handlerErrors: Error[] = [];
    const localHandler = createMcpHandler(
      () =>
        createServer(env, {
          onResourcesChanged: () => localHandler.notify.resourcesChanged(),
        }),
      {
        onerror: (err) => handlerErrors.push(err),
      },
    );

    const listenResponse = await localHandler.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: buildMcpHeaders(
          "subscriptions/listen",
          listenParams,
          "text/event-stream",
        ),
        body: buildMcpBody(70, "subscriptions/listen", listenParams),
      }),
    );

    expect(listenResponse.status).toBe(200);
    expect(listenResponse.headers.get("content-type")).toContain(
      "text/event-stream",
    );
    expect(listenResponse.body).not.toBeNull();

    const stream = createSseEventReader(listenResponse.body!);
    try {
      const ack = await stream.nextEvent();
      expect(ack.method).toBe("notifications/subscriptions/acknowledged");
      expect(ack.params?.notifications).toEqual({
        resourcesListChanged: true,
      });

      const createParams = {
        name: "create_note",
        arguments: {
          title: "Subscription test note",
          body: "Verify list_changed arrives over open stream.",
          category: "general",
        },
      };
      const createRes = await localHandler.fetch(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers: buildMcpHeaders("tools/call", createParams),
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
        new Request("http://localhost/mcp", {
          method: "POST",
          headers: buildMcpHeaders("tools/call", deleteParams),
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
});
