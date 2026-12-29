/**
 * What LinkedIn allows free and paid accounts (spec 011, FLA-2). This is the
 * only place the numbers live. No server imports, so the UI can use it.
 */
export const LINKEDIN_ACCOUNTS = {
  free: {
    noteMaxChars: 200,
    /** In any 31 days. LinkedIn says about 5 a month. */
    requestsWithNotePerMonth: 5,
  },
  paid: {
    noteMaxChars: 300,
    requestsWithNotePerMonth: null,
  },
} as const satisfies Record<string, LinkedinAccountLimits>;

export type LinkedinAccountLimits = {
  /** Characters in the note on a connection request. */
  noteMaxChars: number;
  /** Null: no limit. */
  requestsWithNotePerMonth: number | null;
};

export function linkedinAccountLimits(premium: boolean): LinkedinAccountLimits {
  return premium ? LINKEDIN_ACCOUNTS.paid : LINKEDIN_ACCOUNTS.free;
}
