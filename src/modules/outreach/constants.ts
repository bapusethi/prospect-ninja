export const MESSAGE_STATUS = {
  draft: "draft",
  pendingReview: "pending_review",
  approved: "approved",
  rejected: "rejected",
  demoRecorded: "demo_recorded",
  sent: "sent",
  /** Not a connection yet: delivered as a LinkedIn connection request with the message as the note. */
  invitationSent: "invitation_sent",
  failed: "failed",
} as const;

/** A message that went out (or was recorded): its prospect is kept as contact history. */
export function isContactedStatus(status?: string | null): boolean {
  return (
    status === MESSAGE_STATUS.sent ||
    status === MESSAGE_STATUS.invitationSent ||
    status === MESSAGE_STATUS.demoRecorded
  );
}

export type MessageStatus =
  (typeof MESSAGE_STATUS)[keyof typeof MESSAGE_STATUS];

export const GENERATION_STATUS = {
  pending: "pending",
  completed: "completed",
  failed: "failed",
  demo: "demo",
} as const;

export function draftGenerationLabel(message?: {
  generationStatus?: string | null;
  aiProvider?: string | null;
  body?: string | null;
  originalBody?: string | null;
} | null): { key: string; label: string } {
  if (!message) {
    return { key: "none", label: "None" };
  }
  if (
    message.originalBody &&
    message.body &&
    message.body !== message.originalBody
  ) {
    return { key: "edited", label: "Edited" };
  }
  if (
    message.generationStatus === GENERATION_STATUS.demo ||
    message.aiProvider === "demo"
  ) {
    return { key: "demo", label: "DEMO OUTPUT" };
  }
  if (message.generationStatus === GENERATION_STATUS.failed) {
    return { key: "failed", label: "Failed" };
  }
  if (message.generationStatus === GENERATION_STATUS.pending) {
    return { key: "pending_review", label: "Generating" };
  }
  return { key: "completed", label: "Generated" };
}

export const AUDIT_ACTION = {
  generated: "generated",
  edited: "edited",
  approved: "approved",
  rejected: "rejected",
  sendAttempted: "send_attempted",
  sendSucceeded: "send_succeeded",
  invitationSent: "invitation_sent",
  sendFailed: "send_failed",
  /** Nothing sent: a connection request limit is reached, so it waits (spec 010, PLN-8). */
  sendWaiting: "send_waiting",
  demoSend: "demo_send",
  /** The user sent it outside the app (e.g. pasted into LinkedIn) and recorded that here. */
  markedSent: "marked_sent",
} as const;
