/** Spec 004: versioned system prompts with one active version. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { activateVersion, createVersion, getActivePrompt, listVersions, PROMPT_KEYS } from "@/modules/prompts/service";
import { createUser, deleteCreatedUsers, hasDatabase } from "./support/db";

const KEY = PROMPT_KEYS.outreachDraft;

describe.skipIf(!hasDatabase)("system prompt versions", () => {
  let userId: string;
  let originalActive: Awaited<ReturnType<typeof prisma.activeSystemPrompt.findUnique>>;
  const createdVersionIds: string[] = [];
  const suffix = Date.now();

  beforeAll(async () => {
    userId = (await createUser("prompts")).id;
    originalActive = await prisma.activeSystemPrompt.findUnique({ where: { key: KEY } });
  });

  afterAll(async () => {
    // The active prompt is shared by every user: put the original back.
    if (originalActive) {
      const { versionId, activatedById, activatedAt } = originalActive;
      await prisma.activeSystemPrompt.upsert({
        where: { key: KEY },
        create: { key: KEY, versionId, activatedById },
        update: { versionId, activatedById, activatedAt },
      });
    } else {
      await prisma.activeSystemPrompt.deleteMany({ where: { key: KEY } });
    }
    await prisma.systemPromptVersion.deleteMany({ where: { id: { in: createdVersionIds } } });
    await deleteCreatedUsers();
  });

  it("saves each version as the next number, trimmed", async () => {
    const latest = (await listVersions(KEY)).versions[0]?.version ?? 0;

    const v1 = await createVersion({ key: KEY, content: `Prompt A ${suffix}` }, userId);
    const v2 = await createVersion({ key: KEY, content: `  Prompt B ${suffix}  ` }, userId);
    createdVersionIds.push(v1.id, v2.id);

    expect(v1.version).toBe(latest + 1);
    expect(v2.version).toBe(latest + 2);
    expect(v2.content).toBe(`Prompt B ${suffix}`);
  });

  it("refuses an empty prompt", async () => {
    await expect(createVersion({ key: KEY, content: "   " }, userId)).rejects.toThrow(/empty/);
  });

  it("keeps exactly one active version", async () => {
    const [first, second] = createdVersionIds;

    await activateVersion(first, userId);
    expect((await getActivePrompt(KEY)).versionId).toBe(first);

    await activateVersion(second, userId);
    const list = await listVersions(KEY);
    expect(list.activeVersionId).toBe(second);
    expect(list.versions.filter((version) => version.isActive)).toHaveLength(1);
  });
});
