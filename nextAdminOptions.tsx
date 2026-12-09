import type { ModelName, ModelOptions, NextAdminOptions } from "@premieroctet/next-admin";
import { Prisma } from "@prisma/client";

/**
 * Per-model overrides. next-admin lists only the models in `options.model`
 * once it has any entry, so every model is listed below with these merged in.
 */
const overrides: ModelOptions<ModelName> = {
  // Spec 004, PRM-1: prompt versions are immutable, and activation goes
  // through /admin/prompts. Both tables are read-only here.
  SystemPromptVersion: {
    title: "Prompt versions",
    permissions: [],
    list: { display: ["key", "version", "note", "createdAt"] },
  },
  ActiveSystemPrompt: {
    title: "Active prompts",
    permissions: [],
  },
};

const options: NextAdminOptions = {
  title: "My awesome admin",

  model: Object.fromEntries(
    Object.values(Prisma.ModelName).map((name) => [name, overrides[name as ModelName] ?? {}]),
  ) as ModelOptions<ModelName>,

  pages: {
    "/prompts": { title: "Prompt playground", icon: "SparklesIcon" },
  },
};

export default options;
