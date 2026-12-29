import {
  APICallError,
  generateText,
  InvalidPromptError,
  jsonSchema,
  LoadAPIKeyError,
  NoObjectGeneratedError,
  Output,
  RetryError,
  type LanguageModel,
} from 'ai';
import { anthropic } from "@ai-sdk/anthropic";
import { openai } from "@ai-sdk/openai";
import { DRAFT_JSON_SCHEMA } from "@/modules/ai/draftSchema";
import {
  buildFitPrompt,
  FIT_JSON_SCHEMA,
  FIT_SYSTEM_PROMPT,
  normalizeFitOutput,
  type FitBatchResult,
  type FitCampaign,
  type FitCandidate,
  type FitModelOutput,
} from "@/modules/ai/fit";
import { env } from "@/lib/env";
import { buildFactPack } from "@/modules/ai/facts";
import { DEFAULT_NOTE_LIMIT, withNoteLimit } from "@/modules/ai/noteLimit";
import { getActivePrompt, PROMPT_KEYS } from "@/modules/prompts/service";
import { parseAiDraftOutput } from "@/modules/ai/output";
import type { AiProvider, DraftContext, GenerateOptions, GeneratedDraft } from "@/modules/ai/types";
import type { AiDraftOutput } from "@/modules/ai/output";

export type AiProviderName = "openai" | "anthropic";

// The schema file is library-agnostic; give it the AI SDK's types here.
const draftSchema = jsonSchema<AiDraftOutput>(DRAFT_JSON_SCHEMA);
const fitSchema = jsonSchema<FitModelOutput>(FIT_JSON_SCHEMA);

const PROVIDERS: Record<
  AiProviderName,
  { label: string; model: () => string; languageModel: (model: string) => LanguageModel }
> = {
  openai: {
    label: "OpenAI",
    model: () => env.openaiModel,
    languageModel: (model) => openai(model),
  },
  anthropic: {
    label: "Anthropic",
    model: () => "claude-opus-5-5",
    languageModel: (model) => anthropic(model),
  },
};

function resolveProviderName(setting: string): AiProviderName {
  return setting.toLowerCase() === "anthropic" ? "anthropic" : "openai";
}

export class AiRateLimitError extends Error {
  constructor(provider: string) {
    super(`${provider} rate limit reached. Try again in a moment.`);
    this.name = "AiRateLimitError";
  }
}

const MAX_RAW_IN_ERROR = 500;

function truncate(text: string): string {
  return text.length > MAX_RAW_IN_ERROR
    ? `${text.slice(0, MAX_RAW_IN_ERROR)}…`
    : text;
}

/** Turns an AI SDK error into an error with a clear, user-facing message. */
function toProviderError(error: unknown, provider: string, model: string): Error {
  if (LoadAPIKeyError.isInstance(error)) {
    // The SDK's message names the env var it looked for (OPENAI_API_KEY, ANTHROPIC_API_KEY).
    return new Error(error.message);
  }

  // Retryable failures (429, 5xx) surface as RetryError once retries run out.
  const apiError = RetryError.isInstance(error) ? error.lastError : error;

  if (APICallError.isInstance(apiError)) {
    const status = apiError.statusCode;
    if (status === 429) {
      if (apiError.responseBody?.includes("insufficient_quota")) {
        return new Error(`${provider} quota exhausted. Check the account's billing and credits.`);
      }
      return new AiRateLimitError(provider);
    }
    if (status === 401) {
      return new Error(`${provider} rejected the API key (401).`);
    }
    if (status === 403) {
      return new Error(`This ${provider} key has no access to model "${model}" (403).`);
    }
    if (status === 404) {
      return new Error(`${provider} model "${model}" was not found (404).`);
    }
    if (status === 400) {
      return new Error(`${provider} rejected the request (400): ${apiError.message}`);
    }
    if (status !== undefined && status >= 500) {
      return new Error(`${provider} is unavailable (${status}). Try again shortly.`);
    }
    return new Error(`${provider} request failed${status ? ` (${status})` : ""}: ${apiError.message}`);
  }

  if (NoObjectGeneratedError.isInstance(error)) {
    console.error("[ai] no valid draft generated:", error.message, "\nRaw text:", error.text);
    return new Error(
      `AI response did not match the draft schema.\n\nRaw AI output:\n${truncate(error.text ?? "")}`,
    );
  }

  if (InvalidPromptError.isInstance(error)) {
    return new Error(`Invalid AI prompt: ${error.message}`);
  }

  if (RetryError.isInstance(error)) {
    return new Error(`${provider} request failed after retries: ${error.message}`);
  }

  return error instanceof Error ? error : new Error(`${provider} request failed.`);
}

/**
 * The playground's prompt when given (an unsaved prompt has no version), else
 * the active one for the sender's LinkedIn type; with the sender's note limit put in.
 */
export async function resolveDraftPrompt(options: GenerateOptions) {
  // Non-premium users have their own prompt (spec 011, FLA-3).
  const free = options.noteLimit !== undefined && options.noteLimit !== DEFAULT_NOTE_LIMIT;
  const prompt =
    options.systemPrompt !== undefined
      ? { content: options.systemPrompt, version: null }
      : await getActivePrompt(free ? PROMPT_KEYS.outreachDraftFree : PROMPT_KEYS.outreachDraft);
  return {
    version: prompt.version,
    content: withNoteLimit(prompt.content, options.noteLimit, options.tooLong),
    promptKey: free && options.systemPrompt === undefined ? PROMPT_KEYS.outreachDraftFree : undefined,
  };
}

export class AIProviderImpl implements AiProvider {
  id: AiProviderName;
  label: string;
  model: string;

  /** Defaults to AI_PROVIDER: "anthropic" selects Anthropic; anything else selects OpenAI. */
  constructor(provider: AiProviderName = resolveProviderName(env.aiProvider), model?: string) {
    this.id = provider;
    this.label = PROVIDERS[provider].label;
    this.model = model ?? PROVIDERS[provider].model();
  }

  /**
   * One structured-output call at temperature 0 (OpenAI), for callers that own
   * their prompt and schema, such as the connection-note judge (spec 007).
   */
  async generateStructured(request: {
    instructions: string;
    prompt: string;
    schema: Record<string, unknown>;
    name: string;
  }): Promise<{ output: unknown; provider: string; model: string }> {
    try {
      const completion = await generateText({
        model: PROVIDERS[this.id].languageModel(this.model),
        temperature: this.id === "openai" ? 0 : undefined,
        instructions: request.instructions,
        prompt: request.prompt,
        output: Output.object({
          schema: jsonSchema<unknown>(request.schema as Parameters<typeof jsonSchema>[0]),
          name: request.name,
        }),
      });
      return { output: completion.output, provider: this.id, model: this.model };
    } catch (error) {
      throw toProviderError(error, this.label, this.model);
    }
  }

  async generate(context: DraftContext, options: GenerateOptions = {}): Promise<GeneratedDraft> {
    const facts = buildFactPack(context);
    const prompt = await resolveDraftPrompt(options);

    let output: AiDraftOutput;
    try {
      const completion = await generateText({
        model: PROVIDERS[this.id].languageModel(this.model),
        temperature: this.id === "openai" ? 0.4 : undefined,
        instructions: prompt.content,
        prompt: JSON.stringify(facts),
        output: Output.object({
          schema: draftSchema,
          name: "outreach_draft",
        }),
      });
      output = completion.output;
    } catch (error) {
      throw toProviderError(error, this.label, this.model);
    }

    let parsed;
    try {
      parsed = parseAiDraftOutput(output);
    } catch (parseError) {
      const reason =
        parseError instanceof Error ? parseError.message : "Invalid AI response.";
      const raw = JSON.stringify(output);
      console.error("[ai] draft rejected:", reason, "\nRaw output:", raw);
      throw new Error(`${reason}\n\nRaw AI output:\n${truncate(raw)}`);
    }

    return {
      ...parsed,
      provider: this.id,
      model: this.model,
      demo: false,
      promptVersion: prompt.version,
      promptKey: prompt.promptKey,
      systemPrompt: prompt.content,
    };
  }

  async scoreFitBatch(
    campaign: FitCampaign,
    candidates: FitCandidate[],
  ): Promise<FitBatchResult> {
    const started = Date.now();
    if (candidates.length === 0) {
      return { results: [], missingKeys: [], provider: this.id, model: this.model, demo: false, latencyMs: 0 };
    }
    let completion;
    try {
      completion = await generateText({
        model: PROVIDERS[this.id].languageModel(this.model),
        temperature: this.id === "openai" ? 0 : undefined,
        instructions: FIT_SYSTEM_PROMPT,
        prompt: buildFitPrompt(campaign, candidates),
        output: Output.object({ schema: fitSchema, name: "prospect_fit_scores" }),
      });
    } catch (error) {
      throw toProviderError(error, this.label, this.model);
    }
    return {
      ...normalizeFitOutput(completion.output, candidates),
      provider: this.id,
      model: this.model,
      demo: false,
      usage: {
        inputTokens: completion.usage.inputTokens,
        outputTokens: completion.usage.outputTokens,
      },
      latencyMs: Date.now() - started,
    };
  }

}
