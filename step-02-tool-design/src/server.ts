import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const NOTE_KEY_PREFIX = "note:";

const noteCategorySchema = z
  .enum(["follow_up", "pricing", "support", "general"])
  .describe(
    "Note category: 'follow_up' for sales callbacks, 'pricing' for quotes and price lists, 'support' for customer issues, or 'general' for other notes.",
  );

const noteSummarySchema = z.object({
  id: z.string().describe("Unique note identifier (for example 'note_...')."),
  title: z.string().describe("Short headline for the note."),
  category: noteCategorySchema,
  account: z
    .string()
    .nullable()
    .describe("Optional customer account name (for example 'Karachi Foods'), or null."),
  createdAt: z.string().describe("ISO 8601 UTC timestamp when the note was created."),
});

const noteRecordSchema = noteSummarySchema.extend({
  body: z.string().describe("Full text of the account note."),
});

const listNotesInputSchema = z.object({
  limit: z
    .number()
    .int("Limit must be a whole number.")
    .min(1, "Limit must be at least 1.")
    .max(50, "Limit must be 50 or fewer.")
    .default(20)
    .describe("Maximum number of note summaries to return per page (1 to 50, defaults to 20)."),
  cursor: z
    .string()
    .trim()
    .min(1, "Cursor must not be empty when provided.")
    .max(512, "Cursor must be 512 characters or fewer.")
    .optional()
    .describe("Pagination cursor returned by an earlier list_notes call to load the next page."),
});

const listNotesOutputSchema = z.object({
  notes: z
    .array(noteSummarySchema)
    .describe("Page of note summaries (without full bodies). Call get_note to read a full note."),
  hasMore: z.boolean().describe("True when additional pages of notes are available."),
  nextCursor: z
    .string()
    .nullable()
    .describe("Cursor to pass to list_notes for the next page, or null when no more notes exist."),
});

const getNoteInputSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, "Note ID must not be empty.")
    .max(100, "Note ID must be 100 characters or fewer.")
    .describe("ID of the note to retrieve (obtained from list_notes or create_note)."),
});

const getNoteOutputSchema = z.object({
  note: noteRecordSchema,
});

const createNoteInputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Title must not be empty.")
    .max(120, "Title must be 120 characters or fewer.")
    .describe("Short summary headline for the note."),
  body: z
    .string()
    .trim()
    .min(1, "Body must not be empty.")
    .max(4000, "Body must be 4,000 characters or fewer.")
    .describe("Full note content (for example call details, requested items, or dates)."),
  category: noteCategorySchema.default("general"),
  account: z
    .string()
    .trim()
    .min(1, "Account name must not be empty when provided.")
    .max(120, "Account name must be 120 characters or fewer.")
    .optional()
    .describe("Optional customer or distributor account name (for example 'Karachi Foods')."),
});

const createNoteOutputSchema = z.object({
  note: noteRecordSchema,
});

const deleteNoteInputSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, "Note ID must not be empty.")
    .max(100, "Note ID must be 100 characters or fewer.")
    .describe("ID of the note to permanently delete (confirm with list_notes first if unsure)."),
});

const deleteNoteOutputSchema = z.object({
  deleted: z.boolean().describe("True when the note was deleted."),
  id: z.string().describe("ID of the deleted note."),
  title: z.string().describe("Title of the deleted note."),
});

type NoteRecord = z.infer<typeof noteRecordSchema>;
type NoteSummary = z.infer<typeof noteSummarySchema>;

function noteKey(id: string): string {
  return `${NOTE_KEY_PREFIX}${id}`;
}

function toSummary(note: NoteRecord): NoteSummary {
  return {
    id: note.id,
    title: note.title,
    category: note.category,
    account: note.account,
    createdAt: note.createdAt,
  };
}

function toolError(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

function parseStoredNote(raw: string): NoteRecord | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    const validated = noteRecordSchema.safeParse(parsed);
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
}

/**
 * Creates a fresh stateless McpServer instance bound to a single request's Env.
 */
export function createServer(env: Env): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "0.1.0",
  });

  server.registerTool(
    "list_notes",
    {
      title: "List Account Notes",
      description:
        "List saved Stockroom account note summaries (ID, title, category, account, createdAt) with cursor pagination. Does NOT return full note bodies—call get_note with an ID to read full text. Does not create or delete notes.",
      inputSchema: listNotesInputSchema,
      outputSchema: listNotesOutputSchema,
      annotations: {
        title: "List Account Notes",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, cursor }) => {
      let listed: KVNamespaceListResult<unknown>;
      try {
        listed = await env.NOTES.list({
          prefix: NOTE_KEY_PREFIX,
          limit,
          ...(cursor !== undefined ? { cursor } : {}),
        });
      } catch {
        return toolError(
          "Could not list notes with that pagination cursor. Call list_notes without a cursor to start from the first page.",
        );
      }

      const notes: NoteSummary[] = [];
      for (const entry of listed.keys) {
        const metaParsed = noteSummarySchema.safeParse(entry.metadata);
        if (metaParsed.success) {
          notes.push(metaParsed.data);
          continue;
        }
        const raw = await env.NOTES.get(entry.name);
        if (raw === null) continue;
        const record = parseStoredNote(raw);
        if (record !== null) {
          notes.push(toSummary(record));
        }
      }

      const hasMore = !listed.list_complete;
      const nextCursor = listed.list_complete ? null : listed.cursor;

      const summaryLines =
        notes.length === 0
          ? "No account notes found."
          : [
              `Found ${notes.length} note(s)${hasMore ? " (more available via nextCursor)" : ""}:`,
              ...notes.map(
                (note) =>
                  `- ${note.id} | ${note.title} [${note.category}]${note.account ? ` (${note.account})` : ""}`,
              ),
            ].join("\n");

      return {
        content: [{ type: "text", text: summaryLines }],
        structuredContent: {
          notes,
          hasMore,
          nextCursor,
        },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get Account Note",
      description:
        "Fetch the full details and body of one Stockroom account note by ID. Use this when you have a note ID and need the full text; if you do not know the ID yet, call list_notes first.",
      inputSchema: getNoteInputSchema,
      outputSchema: getNoteOutputSchema,
      annotations: {
        title: "Get Account Note",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const raw = await env.NOTES.get(noteKey(id));
      if (raw === null) {
        return toolError(
          `Note "${id}" was not found. Call list_notes to see available note IDs.`,
        );
      }

      const note = parseStoredNote(raw);
      if (note === null) {
        return toolError(
          `Stored data for note "${id}" is invalid or unreadable. Call list_notes to inspect valid notes or recreate the note.`,
        );
      }

      const accountPart = note.account ? ` | Account: ${note.account}` : "";
      return {
        content: [
          {
            type: "text",
            text: [
              `Note ${note.id} [${note.category}]${accountPart}`,
              `Title: ${note.title}`,
              `Created: ${note.createdAt}`,
              `Body (stored user note data): ${note.body}`,
            ].join("\n"),
          },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create Account Note",
      description:
        "Create and save a new Stockroom sales or account note in Workers KV and return its generated ID. Use this only when saving a new note; do not use it to read, list, or delete notes.",
      inputSchema: createNoteInputSchema,
      outputSchema: createNoteOutputSchema,
      annotations: {
        title: "Create Account Note",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ title, body, category, account }) => {
      const note: NoteRecord = {
        id: `note_${crypto.randomUUID()}`,
        title,
        body,
        category,
        account: account ?? null,
        createdAt: new Date().toISOString(),
      };

      await env.NOTES.put(noteKey(note.id), JSON.stringify(note), {
        metadata: toSummary(note),
      });

      const accountPart = note.account ? ` for ${note.account}` : "";
      return {
        content: [
          {
            type: "text",
            text: `Created note ${note.id} ("${note.title}", ${note.category}${accountPart}).`,
          },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete Account Note",
      description:
        "Permanently delete a Stockroom account note by ID. Use this only when asked to remove a specific note; if you do not have the exact ID, call list_notes first to confirm it.",
      inputSchema: deleteNoteInputSchema,
      outputSchema: deleteNoteOutputSchema,
      annotations: {
        title: "Delete Account Note",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const key = noteKey(id);
      const raw = await env.NOTES.get(key);
      if (raw === null) {
        return toolError(
          `Note "${id}" was not found, so nothing was deleted. Call list_notes to see existing note IDs.`,
        );
      }

      const existing = parseStoredNote(raw);
      await env.NOTES.delete(key);

      const title = existing?.title ?? "(unreadable note)";
      return {
        content: [
          {
            type: "text",
            text: `Deleted note ${id} ("${title}").`,
          },
        ],
        structuredContent: {
          deleted: true,
          id,
          title,
        },
      };
    },
  );

  return server;
}
