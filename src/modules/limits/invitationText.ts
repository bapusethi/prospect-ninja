/**
 * Spec 010, PLN-8 and PLN-9: what a message's send fields mean, and the text
 * for each. No server imports, so client components can use it.
 */

export const WAIT_REASON = {
  daily: "daily_limit",
  weekly: "weekly_limit",
  /** LinkedIn or Unipile refused; they don't say which limit or for how long. */
  linkedin: "linkedin_limit",
  /** Still refused after 7 days: no longer waiting, the user must send it. */
  gaveUp: "gave_up",
} as const;

export type WaitReason = (typeof WAIT_REASON)[keyof typeof WAIT_REASON];

/** The reasons for which the app will send the message itself later. */
export const WAITING_REASONS: string[] = [WAIT_REASON.daily, WAIT_REASON.weekly, WAIT_REASON.linkedin];

/** A send that started longer ago than this is taken to have been cut off. */
export const SEND_CLAIM_MS = 5 * 60 * 1000;

/**
 * A background send still queued after this long never ran (Inngest is down, or
 * doesn't know the function), so the user can send it. A full batch takes about 30
 * minutes. If the job runs after all, a message the user has sent or
 * queued again is skipped.
 */
export const SEND_LOST_MS = 60 * 60 * 1000;

export type SendFields = {
  sendQueuedAt: Date | string | null;
  sendStartedAt: Date | string | null;
  sendAfter: Date | string | null;
  sendWaitReason: string | null;
};

export type SendState = "sending" | "waiting" | "gave_up" | null;

/** Queued for a background send that never ran. */
export function isSendLost(message: Pick<SendFields, "sendQueuedAt">, now = new Date()): boolean {
  return message.sendQueuedAt !== null && now.getTime() - new Date(message.sendQueuedAt).getTime() >= SEND_LOST_MS;
}

/** Where an approved message is on its way out. Null: it waits for the user. */
export function sendState(message: SendFields, now = new Date()): SendState {
  if (message.sendStartedAt && now.getTime() - new Date(message.sendStartedAt).getTime() < SEND_CLAIM_MS) {
    return "sending";
  }
  if (message.sendWaitReason && WAITING_REASONS.includes(message.sendWaitReason)) {
    return "waiting";
  }
  if (message.sendQueuedAt && !isSendLost(message, now)) {
    return "sending";
  }
  return message.sendWaitReason === WAIT_REASON.gaveUp ? "gave_up" : null;
}

export const SEND_STATE_LABEL = { sending: "Sending…", waiting: "Waiting to send" } as const;

/** The text for a waiting message. `when` is the time already formatted for the user. */
export function waitText(
  reason: string | null,
  when: string,
  limits: { perDay: number; perWeek: number },
): string | null {
  const saved = "This one hasn't been sent yet. Your approval is saved, and we'll";
  switch (reason) {
    case WAIT_REASON.daily:
      return `You've reached today's limit of ${limits.perDay} connection requests. ${saved} send it automatically after ${when}.`;
    case WAIT_REASON.weekly:
      return `You've reached this week's limit of ${limits.perWeek} connection requests. ${saved} send it automatically from ${when}.`;
    case WAIT_REASON.linkedin:
      return `LinkedIn isn't accepting more connection requests from your account right now. ${saved} try again from ${when}.`;
    case WAIT_REASON.gaveUp:
      return "LinkedIn still isn't accepting connection requests from your account, so we've stopped trying. Check your LinkedIn account, then send this from the Send page.";
    default:
      return null;
  }
}
