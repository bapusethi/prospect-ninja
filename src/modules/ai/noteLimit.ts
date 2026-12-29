import { LINKEDIN_ACCOUNTS } from "@/config/linkedinAccounts";

/**
 * Spec 011, FLA-3: puts the sender's note length limit in the draft prompt. No
 * server imports: the admin playground uses it too.
 */

/** The limit of a paid account, which prompts without the placeholder are written for. */
export const DEFAULT_NOTE_LIMIT = LINKEDIN_ACCOUNTS.paid.noteMaxChars;

/** Written in a prompt where the number goes; replaced each time a draft is written. */
export const NOTE_LIMIT_PLACEHOLDER = "{{NOTE_LIMIT}}";
const PLACEHOLDER = /\{\{\s*NOTE_LIMIT\s*\}\}/g;

/**
 * The text added at the end of a prompt that doesn't give the sender's limit, or
 * still has the paid limit written in somewhere. Null when it isn't needed, and
 * always for a paid account.
 */
export function noteLimitBlock(prompt: string, noteLimit: number = DEFAULT_NOTE_LIMIT): string | null {
  const filled = prompt.replace(PLACEHOLDER, String(noteLimit));
  const says = (limit: number) => new RegExp(`\\b${limit}\\b`).test(filled);
  if (noteLimit === DEFAULT_NOTE_LIMIT || (says(noteLimit) && !says(DEFAULT_NOTE_LIMIT))) {
    return null;
  }
  return `LENGTH LIMIT FOR THIS SENDER. This replaces every other length limit or target above, including ${DEFAULT_NOTE_LIMIT} characters. The message must be ${noteLimit} characters or fewer, counting every letter, space, punctuation mark and line break. Aim for ${Math.ceil(noteLimit * 0.9)} to ${noteLimit - 1}. If everything doesn't fit, keep one specific detail about the prospect, what the sender offers and one short question, and cut the rest.`;
}

/**
 * The system prompt with the sender's limit. `tooLong` holds the lengths of
 * drafts already written that didn't fit, for a free account's second attempt.
 */
export function withNoteLimit(
  prompt: string,
  noteLimit: number = DEFAULT_NOTE_LIMIT,
  tooLong: number[] = [],
): string {
  const parts = [prompt.replace(PLACEHOLDER, String(noteLimit))];
  const block = noteLimitBlock(prompt, noteLimit);
  if (block) {
    parts.push(block);
  }
  if (noteLimit !== DEFAULT_NOTE_LIMIT && tooLong.length > 0) {
    parts.push(
      `Earlier drafts were ${tooLong.join(", ")} characters long: too long to send. Write a clearly shorter one.`,
    );
  }
  return parts.join("\n\n");
}
