/**
 * JSON Schema for a generated outreach draft, used for structured output.
 * Plain JSON Schema with no library types; `as const` keeps literal values
 * like `type: "object"` so callers can apply their own schema type.
 */
export const DRAFT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "message",
    "personalizationReason",
    "personalizationEvidence",
    "confidence",
  ] as string[], // mutable: schema types (e.g. JSONSchema7) reject readonly arrays
  properties: {
    message: { type: "string" },
    personalizationReason: { type: "string" },
    personalizationEvidence: {
      type: "array",
      items: { type: "string" },
      description:
        'Each item cites one supplied field, prefixed "verified:", "campaign:" or "activity:".',
    },
    confidence: {
      type: "number",
      description: "Number from 0 to 1.",
    },
  },
} as const;
