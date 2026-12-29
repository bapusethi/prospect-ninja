import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma, runInteractiveTransaction } from "@/lib/db";
import { DEFAULT_DRAFT_SYSTEM_PROMPT, DEFAULT_FREE_DRAFT_SYSTEM_PROMPT } from "@/modules/ai/facts";

/**
 * Spec 004: AI system prompts stored as immutable, numbered versions, with one
 * active version per key.
 */

export const PROMPT_KEYS = {
  outreachDraft: "outreach_draft",
  /** For Non-premium users (spec 011, FLA-3). */
  outreachDraftFree: "outreach_draft_free",
} as const;

export type PromptKey = (typeof PROMPT_KEYS)[keyof typeof PROMPT_KEYS];

const PROMPT_KEY_VALUES = Object.values(PROMPT_KEYS) as [PromptKey, ...PromptKey[]];

/** The prompt in code for each key: the fallback when the database has none (PRM-3). */
const CODE_PROMPTS: Record<PromptKey, string> = {
  outreach_draft: DEFAULT_DRAFT_SYSTEM_PROMPT,
  outreach_draft_free: DEFAULT_FREE_DRAFT_SYSTEM_PROMPT,
};

export const MAX_PROMPT_CHARS = 20_000;
export const MAX_NOTE_CHARS = 200;

export const promptKeySchema = z.enum(PROMPT_KEY_VALUES);

export const promptContentSchema = z
  .string()
  .trim()
  .min(1, "The prompt cannot be empty.")
  .max(MAX_PROMPT_CHARS, `The prompt must be ${MAX_PROMPT_CHARS.toLocaleString("en-US")} characters or fewer.`);

export const createVersionSchema = z.object({
  key: promptKeySchema,
  content: promptContentSchema,
  note: z.string().trim().max(MAX_NOTE_CHARS, `The note must be ${MAX_NOTE_CHARS} characters or fewer.`).default(""),
  activate: z.boolean().default(false),
});

export type ActivePrompt = {
  content: string;
  /** null when the code fallback is used. */
  versionId: string | null;
  version: number | null;
};

/**
 * The prompt in use for `key`. Never throws: with no active version, or when
 * the database can't be read, it logs and returns the prompt in code.
 * Not cached, so an activation applies to the next draft on every instance.
 */
export async function getActivePrompt(key: PromptKey): Promise<ActivePrompt> {
  try {
    const active = await prisma.activeSystemPrompt.findUnique({
      where: { key },
      select: { version: { select: { id: true, version: true, content: true } } },
    });
    if (active) {
      return {
        content: active.version.content,
        versionId: active.version.id,
        version: active.version.version,
      };
    }
    console.warn(`[prompts] no active "${key}" prompt; using the prompt in code.`);
  } catch (error) {
    console.error(
      `[prompts] could not read the active "${key}" prompt; using the prompt in code:`,
      error instanceof Error ? error.message : error,
    );
  }
  return { content: CODE_PROMPTS[key], versionId: null, version: null };
}

export async function listVersions(key: PromptKey) {
  const [versions, active] = await Promise.all([
    prisma.systemPromptVersion.findMany({
      where: { key },
      orderBy: { version: "desc" },
      include: { createdBy: { select: { email: true, name: true } } },
    }),
    prisma.activeSystemPrompt.findUnique({ where: { key } }),
  ]);
  return {
    activeVersionId: active?.versionId ?? null,
    activatedAt: active?.activatedAt ?? null,
    versions: versions.map((row) => ({
      id: row.id,
      key: row.key,
      version: row.version,
      content: row.content,
      note: row.note,
      createdAt: row.createdAt,
      createdBy: row.createdBy ? { email: row.createdBy.email, name: row.createdBy.name } : null,
      isActive: row.id === active?.versionId,
    })),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

async function setActive(
  tx: Prisma.TransactionClient,
  key: string,
  versionId: string,
  actorId: string | null,
) {
  await tx.activeSystemPrompt.upsert({
    where: { key },
    create: { key, versionId, activatedById: actorId },
    update: { versionId, activatedById: actorId, activatedAt: new Date() },
  });
}

/** Saves `content` as version N+1 of `key` and, when asked, makes it active (PRM-1, PRM-2). */
export async function createVersion(input: unknown, actorId: string | null) {
  const parsed = createVersionSchema.parse(input);
  const attempt = () =>
    runInteractiveTransaction(async (tx) => {
      const latest = await tx.systemPromptVersion.aggregate({
        where: { key: parsed.key },
        _max: { version: true },
      });
      const created = await tx.systemPromptVersion.create({
        data: {
          key: parsed.key,
          version: (latest._max.version ?? 0) + 1,
          content: parsed.content,
          note: parsed.note,
          createdById: actorId,
        },
      });
      if (parsed.activate) {
        await setActive(tx, parsed.key, created.id, actorId);
      }
      return created;
    });
  try {
    return await attempt();
  } catch (error) {
    // Another admin saved the same version number at the same moment: take the next one.
    if (isUniqueViolation(error)) {
      return attempt();
    }
    throw error;
  }
}

/** Makes an existing version the one in use for its key (PRM-2). */
export async function activateVersion(versionId: string, actorId: string | null) {
  return runInteractiveTransaction(async (tx) => {
    const version = await tx.systemPromptVersion.findUnique({ where: { id: versionId } });
    if (!version) {
      throw new Error("Prompt version not found.");
    }
    await setActive(tx, version.key, version.id, actorId);
    return version;
  });
}
