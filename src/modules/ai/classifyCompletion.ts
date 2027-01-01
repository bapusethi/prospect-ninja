import { env } from "@/lib/env";
import { AIProviderImpl } from "@/modules/ai/aiProviderImpl";
import type { StructuredCompletion } from "@/modules/ai/judge";

/** The LLM call that tags inbox threads (spec 012), or null in demo mode: nothing is tagged then. */
export function classifyCompletion(): StructuredCompletion | null {
  if (env.aiProvider.toLowerCase() === "demo") {
    return null;
  }
  const provider = new AIProviderImpl();
  return (request) => provider.generateStructured(request);
}
