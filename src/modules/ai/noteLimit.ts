import { LINKEDIN_ACCOUNTS } from "@/config/linkedinAccounts";

/**
 * Spec 011, FLA-3: the note length limit added to the draft prompt for free
 * LinkedIn accounts. No server imports: the admin playground shows it too.
 */

/** The limit the stored prompt versions are written for; it needs no block. */
export const DEFAULT_NOTE_LIMIT = LINKEDIN_ACCOUNTS.paid.noteMaxChars;

/** The text added at the end of the prompt, or null when the prompt goes out as it is. */
export function noteLimitBlock(noteLimit: number = DEFAULT_NOTE_LIMIT): string | null {
  if (noteLimit === DEFAULT_NOTE_LIMIT) {
    return null;
  }
  return `LENGTH LIMIT FOR THIS SENDER. This replaces every other length limit or target above, including ${DEFAULT_NOTE_LIMIT} characters. The message must be ${noteLimit} characters or fewer, counting every letter, space, punctuation mark and line break. Aim for ${Math.ceil(noteLimit * 0.9)} to ${noteLimit - 1}. If everything doesn't fit, keep one specific detail about the prospect, what the sender offers and one short question, and cut the rest.`;
}

/**
 * The system prompt with the sender's limit. `tooLong` holds the lengths of
 * drafts already written that didn't fit, for the second attempt.
 */
export function withNoteLimit(prompt: string, noteLimit?: number, tooLong: number[] = []): string {
  const block = noteLimitBlock(noteLimit);
  if (!block) {
    return prompt;
  }
  const retry =
    tooLong.length > 0
      ? `\n\nEarlier drafts were ${tooLong.join(", ")} characters long: too long to send. Write a clearly shorter one.`
      : "";
  return `${prompt}\n\n${block}${retry}`;
}
