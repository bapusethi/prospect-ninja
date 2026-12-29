/**
 * Spec 004: versioned system prompts and the admin prompt playground
 * (PRM-1, PRM-2, PRM-3, PRM-4, PRM-6).
 *
 * Offline. Real drafting runs through the legacy OpenAI provider with `fetch`
 * stubbed, so the check sees the exact system prompt sent to the model.
 * Restores the active prompt and removes everything it created.
 */
import { prisma } from "../src/lib/db";
import { env } from "../src/lib/env";
import { DEFAULT_DRAFT_SYSTEM_PROMPT } from "../src/modules/ai/facts";
import { withNoteLimit } from "../src/modules/ai/noteLimit";
import { generateDraftForProspect } from "../src/modules/outreach/service";
import { searchProspects, testDraftForProspect } from "../src/modules/prompts/playground";
import {
  activateVersion,
  createVersion,
  getActivePrompt,
  listVersions,
  PROMPT_KEYS,
} from "../src/modules/prompts/service";

const KEY = PROMPT_KEYS.outreachDraft;

function check(condition: unknown, label: string): asserts condition {
  if (!condition) {
    throw new Error(`FAILED: ${label}`);
  }
  console.log(`  ok  ${label}`);
}

async function expectRejects(run: () => Promise<unknown>, label: string, pattern?: RegExp) {
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    check(!pattern || pattern.test(message), `${label} (${message.split("\n")[0].slice(0, 80)})`);
    return;
  }
  throw new Error(`FAILED: ${label} (no error thrown)`);
}

/** Stubs the OpenAI chat completions call and records the system prompts it was sent. */
function stubOpenAi() {
  const systemPrompts: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("/chat/completions")) {
      return realFetch(input, init);
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      messages: Array<{ role: string; content: string }>;
    };
    systemPrompts.push(body.messages.find((message) => message.role === "system")?.content ?? "");
    const draft = {
      message: "Hi Ada, your work on platform reliability fits what we do: human-approved LinkedIn outreach for B2B teams.",
      personalizationReason: "Uses the headline.",
      personalizationEvidence: ["verified: headline: Platform reliability lead", "campaign: productService"],
      confidence: 0.8,
    };
    return new Response(
      JSON.stringify({
        id: "chatcmpl-test",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "gpt-test",
        choices: [
          { index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(draft) } },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  return { systemPrompts, restore: () => (globalThis.fetch = realFetch) };
}

async function main() {
  env.aiProvider = "legacy";
  env.openaiApiKey = "sk-test-not-a-real-key";
  env.openaiModel = "gpt-test";
  env.rocketreachApiKey = undefined;
  env.unipileApiKey = undefined;

  const suffix = Date.now().toString();
  const originalActive = await prisma.activeSystemPrompt.findUnique({ where: { key: KEY } });
  const createdVersionIds: string[] = [];
  const openai = stubOpenAi();

  const user = await prisma.user.create({
    data: { email: `prm-${suffix}@example.com`, name: "Prompt Tester", passwordHash: "test-hash" },
  });
  const icp = {
    jobTitles: ["CTO"],
    industries: ["SaaS"],
    locations: ["United Kingdom"],
    companySize: "11-50",
    keywords: [],
    exclusions: [],
    productService: "Human-approved LinkedIn outreach for B2B teams.",
    tone: "professional",
  };
  const campaign = await prisma.campaign.create({
    data: { userId: user.id, name: `PRM ${suffix}`, description: "Prompt test campaign.", icp },
  });
  const placeholderCampaign = await prisma.campaign.create({
    data: { userId: user.id, name: `PRM placeholder ${suffix}`, icp: { ...icp, productService: "test" } },
  });
  const fetchedAt = new Date(Date.now() - 60_000);
  const prospectData = {
    userId: user.id,
    provider: "unipile",
    fullName: "Ada Testperson",
    firstName: "Ada",
    lastName: "Testperson",
    headline: "Platform reliability lead",
    jobTitle: "CTO",
    companyName: "Example Ltd",
    matchReasons: [],
    rawProfile: {},
    isDemo: false,
    recentPosts: [{ date: "2026-12-01", text: "Notes on on-call rotations.", isRepost: false }],
    recentPostsFetchedAt: fetchedAt,
  };
  const prospect = await prisma.prospect.create({
    data: {
      ...prospectData,
      campaignId: campaign.id,
      externalId: `prm-${suffix}`,
      linkedinUrl: `https://www.linkedin.com/in/prm-${suffix}`,
    },
  });
  const placeholderProspect = await prisma.prospect.create({
    data: {
      ...prospectData,
      campaignId: placeholderCampaign.id,
      externalId: `prm-p-${suffix}`,
      linkedinUrl: `https://www.linkedin.com/in/prm-p-${suffix}`,
    },
  });

  try {
    console.log("PRM-1: immutable versions");
    const startLatest = (await listVersions(KEY)).versions[0]?.version ?? 0;
    const v1 = await createVersion({ key: KEY, content: `Prompt A ${suffix}`, note: "first" }, user.id);
    createdVersionIds.push(v1.id);
    const v2 = await createVersion({ key: KEY, content: `  Prompt B ${suffix}  `, note: "second" }, user.id);
    createdVersionIds.push(v2.id);
    check(v1.version === startLatest + 1 && v2.version === startLatest + 2, "each save is version N+1");
    check(v2.content === `Prompt B ${suffix}`, "content is trimmed");
    check(
      (await prisma.systemPromptVersion.findUniqueOrThrow({ where: { id: v1.id } })).content === `Prompt A ${suffix}`,
      "an earlier version is unchanged",
    );
    await expectRejects(() => createVersion({ key: KEY, content: "   " }, user.id), "empty prompt is refused", /empty/);
    await expectRejects(
      () => createVersion({ key: KEY, content: "x".repeat(20_001) }, user.id),
      "prompt over 20,000 chars is refused",
    );
    await expectRejects(() => createVersion({ key: "nope", content: "x" }, user.id), "unknown key is refused");
    const versionsAfterSaves = (await listVersions(KEY)).versions.length;
    const parallel = await Promise.all([
      createVersion({ key: KEY, content: `Race 1 ${suffix}` }, user.id),
      createVersion({ key: KEY, content: `Race 2 ${suffix}` }, user.id),
    ]);
    createdVersionIds.push(...parallel.map((row) => row.id));
    check(
      parallel[0].version !== parallel[1].version &&
        (await listVersions(KEY)).versions.length === versionsAfterSaves + 2,
      "two saves at once get different version numbers",
    );

    console.log("PRM-2: exactly one active version");
    await activateVersion(v1.id, user.id);
    check((await getActivePrompt(KEY)).versionId === v1.id, "activating v1 makes it active");
    await activateVersion(v2.id, user.id);
    const list = await listVersions(KEY);
    check(list.activeVersionId === v2.id, "activating v2 moves the pointer");
    check(list.versions.filter((row) => row.isActive).length === 1, "only one version is active");
    const v3 = await createVersion({ key: KEY, content: `Prompt C ${suffix}`, activate: true }, user.id);
    createdVersionIds.push(v3.id);
    check((await getActivePrompt(KEY)).version === v3.version, "save & make active activates the new version");
    await expectRejects(() => activateVersion("missing-version", user.id), "unknown version is refused", /not found/);

    console.log("PRM-3/PRM-4: real drafting uses the active version and records it");
    await generateDraftForProspect(user.id, prospect.id);
    check(openai.systemPrompts.at(-1) === `Prompt C ${suffix}`, "the model got the active version's text");
    const generated = await prisma.messageAuditEvent.findFirstOrThrow({
      where: { message: { prospectId: prospect.id }, action: "generated" },
      orderBy: { createdAt: "desc" },
    });
    check(
      (generated.metadata as { promptVersion?: number }).promptVersion === v3.version,
      `audit metadata records promptVersion ${v3.version}`,
    );
    check(
      (generated.metadata as { systemPrompt?: string }).systemPrompt === `Prompt C ${suffix}`,
      "audit metadata records the system prompt text (PRM-7)",
    );
    await activateVersion(v1.id, user.id);
    await generateDraftForProspect(user.id, prospect.id, { replaceExisting: true });
    check(openai.systemPrompts.at(-1) === `Prompt A ${suffix}`, "rolling back to v1 applies to the next draft");

    await prisma.activeSystemPrompt.delete({ where: { key: KEY } });
    const fallback = await getActivePrompt(KEY);
    check(fallback.version === null && fallback.content === DEFAULT_DRAFT_SYSTEM_PROMPT, "no active version: prompt in code");
    await generateDraftForProspect(user.id, prospect.id, { replaceExisting: true });
    check(openai.systemPrompts.at(-1) === withNoteLimit(DEFAULT_DRAFT_SYSTEM_PROMPT), "drafting still works on the fallback");
    const fallbackEvent = await prisma.messageAuditEvent.findFirstOrThrow({
      where: { message: { prospectId: prospect.id }, action: "generated" },
      orderBy: { createdAt: "desc" },
    });
    const fallbackMeta = fallbackEvent.metadata as { promptVersion?: number | null; systemPrompt?: string };
    check(
      fallbackMeta.promptVersion === null && fallbackMeta.systemPrompt === withNoteLimit(DEFAULT_DRAFT_SYSTEM_PROMPT),
      "on the fallback, the audit records version null and the prompt in code (PRM-7)",
    );

    console.log("PRM-6: test drafts write nothing");
    await activateVersion(v2.id, user.id);
    const counts = async () => ({
      messages: await prisma.outreachMessage.count(),
      audit: await prisma.messageAuditEvent.count(),
      versions: await prisma.systemPromptVersion.count(),
      prospect: await prisma.prospect.findUniqueOrThrow({
        where: { id: prospect.id },
        select: { recentPostsFetchedAt: true, linkedinProviderId: true, recentPosts: true },
      }),
      message: await prisma.outreachMessage.findUniqueOrThrow({ where: { prospectId: prospect.id } }),
    });
    const before = await counts();
    const result = await testDraftForProspect({
      prospectId: prospect.id,
      content: `Unsaved prompt ${suffix}`,
      messageType: "connection_request",
    });
    const after = await counts();
    check(openai.systemPrompts.at(-1) === `Unsaved prompt ${suffix}`, "the model got the unsaved prompt");
    check(result.drafts.length === 1 && (result.drafts[0].draft?.message.length ?? 0) > 0 && result.recentPostsUsed === 1, "returns the draft, using the cached post");
    check(JSON.stringify(before) === JSON.stringify(after), "no row was created or changed");
    check((await getActivePrompt(KEY)).versionId === v2.id, "the active version is unchanged");
    await expectRejects(
      () => testDraftForProspect({ prospectId: placeholderProspect.id, content: "Prompt" }),
      "placeholder product description is refused as in real drafting",
      /real product or service description/,
    );
    await expectRejects(() => testDraftForProspect({ prospectId: "missing", content: "Prompt" }), "unknown prospect is refused");
    await expectRejects(() => testDraftForProspect({ prospectId: prospect.id, content: " " }), "empty prompt is refused");

    const found = await searchProspects("ada testperson");
    check(
      found.some((row) => row.id === prospect.id && row.ownerEmail === user.email && row.recentPosts.length === 1),
      "search finds the prospect with its owner and cached posts",
    );

    console.log("All system prompt checks passed.");
  } finally {
    openai.restore();
    if (originalActive) {
      await prisma.activeSystemPrompt.upsert({
        where: { key: KEY },
        create: { key: KEY, versionId: originalActive.versionId, activatedById: originalActive.activatedById },
        update: { versionId: originalActive.versionId, activatedById: originalActive.activatedById, activatedAt: originalActive.activatedAt },
      });
    } else {
      await prisma.activeSystemPrompt.deleteMany({ where: { key: KEY } });
    }
    await prisma.systemPromptVersion.deleteMany({ where: { id: { in: createdVersionIds } } });
    await prisma.messageAuditEvent.deleteMany({ where: { actorUserId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
