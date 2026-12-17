import { env } from "@/lib/env";
import { AIProviderImpl } from "@/modules/ai/aiProviderImpl";
import type { StructuredCompletion } from "@/modules/ai/judge";

/**
 * The connection-note judge's LLM call (spec 007), shared by the admin
 * playground and real drafting (spec 008). null in demo mode: the judge then
 * runs only its checks done in code.
 */
export function judgeCompletion(): StructuredCompletion | null {
  if (env.aiProvider.toLowerCase() === "demo") {
    return null;
  }
  // "legacy" and "auto" resolve to OpenAI, as drafting's fit scoring does.
  const judge = new AIProviderImpl(undefined, env.judgeModel);
  return (request) => judge.generateStructured(request);
}
