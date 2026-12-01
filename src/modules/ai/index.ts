import { env } from "@/lib/env";
import { demoAiProvider } from "@/modules/ai/demoProvider";
import { AIProviderImpl } from "@/modules/ai/aiProviderImpl";
import { openaiProvider } from "@/modules/ai/openaiProvider";
import type { AiProvider, MessageGenerator } from "@/modules/ai/types";

export function getAiProvider(): AiProvider {
  const mode = env.aiProvider.toLowerCase();
  if (mode === "demo") {
    return demoAiProvider;
  }
  if (mode === "legacy") {
    // The original provider: OpenAI's own SDK instead of the AI SDK.
    return openaiProvider;
  }
  // AIProviderImpl picks OpenAI or Anthropic from AI_PROVIDER.
  return new AIProviderImpl();
}

export function getMessageGenerator(): MessageGenerator {
  const provider = getAiProvider();
  return {
    id: provider.id,
    async generateDraft(context) {
      const draft = await provider.generate(context);
      return { body: draft.message, source: provider.id };
    },
  };
}

export { demoAiProvider };
