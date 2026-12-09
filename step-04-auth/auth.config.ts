import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { buildAuthOptions } from "./src/auth";

// Used only by `npx auth generate` to emit D1 SQL migrations from our Better Auth plugins.
// An in-memory SQLite instance gives Better Auth's Kysely migration compiler a live SQLite
// target so it outputs full CREATE TABLE statements without needing a Worker D1 binding.
export const auth = betterAuth(
  buildAuthOptions({
    baseURL: "http://localhost:8787",
    secret: "cli-schema-generation-placeholder-secret-32b",
    database: new DatabaseSync(":memory:"),
  }),
);
