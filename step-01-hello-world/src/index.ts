import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Create the handler once at module scope, passing a factory so each request
// receives a fresh McpServer instance and never shares state across calls.
const mcpHandler = createMcpHandler(() => createServer());

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }
    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
