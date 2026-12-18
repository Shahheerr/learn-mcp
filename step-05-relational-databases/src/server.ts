import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { normalizeCompanyRole, type McpUserContext } from "./auth";
import {
  answerBusinessQuestionInputSchema,
  answerBusinessQuestionOutputSchema,
  compareDesignsInputSchema,
  compareDesignsOutputSchema,
  compareSchemaDesigns,
  describeSalesSchema,
  describeSchemaInputSchema,
  describeSchemaOutputSchema,
  runBusinessQuestion,
} from "./sales";

const listCompanyMembersInputSchema = z.object({});

const companyMemberSchema = z.object({
  userId: z.string().describe("Unique user ID of the company member."),
  name: z.string().describe("Display name of the member."),
  email: z.string().describe("Email address of the member."),
  role: z.enum(["admin", "member"]).describe("Current role inside this company."),
  joinedAt: z.string().describe("ISO timestamp when the member joined."),
});

const listCompanyMembersOutputSchema = z.object({
  organizationId: z.string().describe("ID of the authenticated company."),
  members: z.array(companyMemberSchema),
});

type CompanyMember = z.infer<typeof companyMemberSchema>;

export interface CreateServerOptions {
  /** Verified identity and live company role resolved by the /mcp auth gate. */
  auth: McpUserContext;
}

function toolError(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

export function createServer(env: Env, options: CreateServerOptions): McpServer {
  const { auth } = options;
  const server = new McpServer({ name: "learn-mcp-step-05", version: "0.1.0" });

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description:
        "Admin-only tool: list all members and their roles in your signed-in Stockroom company. Do not use this for sales or schema questions. Returns a 403-style authorization error when called by a non-admin member.",
      inputSchema: listCompanyMembersInputSchema,
      outputSchema: listCompanyMembersOutputSchema,
      annotations: {
        title: "List Company Members",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      if (auth.role !== "admin") {
        return toolError(
          "Forbidden (403): Only company admins can call list_company_members.",
        );
      }

      const result = await env.AUTH_DB.prepare(
        `SELECT m."userId" AS userId, u."name" AS name, u."email" AS email, m."role" AS role, m."createdAt" AS joinedAt
         FROM "member" m
         INNER JOIN "user" u ON u."id" = m."userId"
         WHERE m."organizationId" = ?
         ORDER BY m."createdAt" ASC`,
      )
        .bind(auth.orgId)
        .all<{
          userId: string;
          name: string;
          email: string;
          role: string;
          joinedAt: string | number;
        }>();

      const members: CompanyMember[] = result.results.map((row) => ({
        userId: row.userId,
        name: row.name,
        email: row.email,
        role: normalizeCompanyRole(row.role),
        joinedAt: String(row.joinedAt),
      }));

      const summary =
        members.length === 0
          ? `No members found for company ${auth.orgId}.`
          : [
              `Company ${auth.orgId} has ${members.length} member(s):`,
              ...members.map((m) => `- ${m.name} <${m.email}> [${m.role}] (${m.userId})`),
            ].join("\n");

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: {
          organizationId: auth.orgId,
          members,
        },
      };
    },
  );

  server.registerTool(
    "describe_schema",
    {
      title: "Describe Sales Schema",
      description:
        "Inspect the relational sales database design in Neon Postgres: returns allowlisted table names, columns, data types, composite primary keys, and foreign keys (including the 3NF tables and optional staging/1NF/2NF reference tables). Use this when asked to explain the database schema or normal forms; do not use it to answer revenue or customer sales questions, and never expect sample rows from it.",
      inputSchema: describeSchemaInputSchema,
      outputSchema: describeSchemaOutputSchema,
      annotations: {
        title: "Describe Sales Schema",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const result = await describeSalesSchema(env, args);
        const summary = result.tables
          .map(
            (t) =>
              `- ${t.schema}.${t.table} [${t.stage}]: PK(${t.primaryKey.join(", ") || "none"}) | ${t.columns.length} columns | ${t.foreignKeys.length} FK(s)`,
          )
          .join("\n");

        return {
          content: [
            {
              type: "text",
              text: `Sales schema metadata (${result.tables.length} allowlisted tables):\n${summary}`,
            },
          ],
          structuredContent: result,
        };
      } catch {
        return toolError("Failed to load sales schema metadata from Postgres.");
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer Business Question",
      description:
        "Answer one of ten fixed, company-scoped Stockroom sales questions against the normalized 3NF Neon Postgres tables (`monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `revenue_by_city`, `monthly_order_count`, `average_order_value`, `units_sold_by_product`, `customers_without_orders`, `products_never_ordered`). Use this for accurate business metrics filtered to the signed-in user's company; do not use it to compare flat vs. normalized anomalies (use compare_designs instead).",
      inputSchema: answerBusinessQuestionInputSchema,
      outputSchema: answerBusinessQuestionOutputSchema,
      annotations: {
        title: "Answer Business Question",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const result = await runBusinessQuestion(env, auth.orgId, args);
        const summary =
          result.rowCount === 0
            ? `Question '${result.question}' for company ${auth.orgId} returned 0 rows.`
            : `Question '${result.question}' for company ${auth.orgId} returned ${result.rowCount} row(s). ${result.notes}`;

        return {
          content: [{ type: "text", text: summary }],
          structuredContent: result,
        };
      } catch {
        return toolError("Failed to run business question against Postgres.");
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat vs. 3NF Designs",
      description:
        "Compare the same fixed question (`revenue_by_city`, `top_products`, `revenue_by_category`, `customer_directory`, or `monthly_revenue`) against both the unnormalized `staging.flat_sales` table and the 3NF `public.*` tables in a single read-only snapshot for the signed-in company. Use this whenever asked why the flat spreadsheet produced wrong totals, duplicate cities, or bundled-product errors.",
      inputSchema: compareDesignsInputSchema,
      outputSchema: compareDesignsOutputSchema,
      annotations: {
        title: "Compare Flat vs. 3NF Designs",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const result = await compareSchemaDesigns(env, auth.orgId, args);
        const summary = [
          `Comparison '${result.comparison}' for company ${auth.orgId}:`,
          `- staging.flat_sales returned ${result.stagingRowCount} row(s)`,
          `- 3NF public tables returned ${result.normalizedRowCount} row(s)`,
          ...result.anomaliesDetected.map((note) => `- Anomaly: ${note}`),
        ].join("\n");

        return {
          content: [{ type: "text", text: summary }],
          structuredContent: result,
        };
      } catch {
        return toolError("Failed to compare schema designs in Postgres.");
      }
    },
  );

  return server;
}
