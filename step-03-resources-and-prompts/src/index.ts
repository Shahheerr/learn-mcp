import { env } from "cloudflare:workers";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Create the handler once at module scope. Each request invokes the factory,
// reading Cloudflare's per-request `env` proxy and building a fresh McpServer
// so no request or binding state is shared at module scope.
const mcpHandler: StatelessMcpHandler = createMcpHandler(() =>
  createServer(env, {
    onResourcesChanged: () => mcpHandler.notify.resourcesChanged(),
  }),
);

export default {
  async fetch(
    request: Request,
    requestEnv: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return mcpHandler(request, requestEnv, ctx);
    }
    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
