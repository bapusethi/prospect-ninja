# 001 — Draft Queue daily approval limit

- **Status:** Draft
- **Owner:**
- **Created:** 2026-12-03
- **Related:** product.md §3 (INV-1, INV-2, INV-5, INV-7), §4.6 (SEND-3, SEND-8, SEND-9)

## 1. Problem

In the Draft Queue (`/drafts`), approving a draft sends it on LinkedIn straight away (SEND-9). Nothing limits how many drafts a user can approve in a day, so a user can push a large backlog to LinkedIn in one sitting. LinkedIn restricts accounts that send too much in a short period, and the account at risk is the user's own.

## 2. Goals

- A user can approve **at most 15 drafts per UTC day in the Draft Queue**.
- The count resets at **00:00 UTC** every day.
- The user can see how many approvals they have left today.
- Prospect discovery and draft generation are **not affected**.

## 3. Non-goals

- Approvals anywhere other than the Draft Queue, such as the message review page (`/prospects/:id/message`) or the API's single-message approve route.
- Limiting sends, connection requests or "Mark as sent" as such.
- Changing the discovery cap (INV-5) or draft generation, editing, regenerating or skipping drafts.
- Configurable or per-plan limits.

## 4. Users and scenarios

- *As a user*, I want the Draft Queue to stop me after 15 approvals a day, so that I don't flood LinkedIn from my account.
- *As a user*, I want to see "Approvals today: 9 / 15 · resets 00:00 UTC", so that I can choose which drafts matter most.
- *As a user* at the limit, I still want to review, edit, regenerate and skip drafts, and to keep getting new prospects and drafts.

## 5. Requirements

Prefix: `DQL` (Draft Queue limit).

### DQL-1 — Daily cap

A user MUST NOT be able to approve more than **15** drafts per UTC calendar day in the Draft Queue. This covers both the per-card **Approve** / **Save & approve** button and the bulk **Approve all** / **Approve (N)** button. The limit is a constant: `DRAFT_QUEUE_DAILY_APPROVAL_LIMIT = 15`.

**Acceptance criteria**

- [ ] Given 15 approvals today, when the user presses Approve on a card, then the draft is not approved or sent, and the card shows the limit message (DQL-5).
- [ ] Given 14 approvals today, when the user approves one more, then it is approved and sent as today, and the count becomes 15.
- [ ] Given user A is at 15, then user B is unaffected (INV-1).

### DQL-2 — What counts

One count is used each time a draft moves to `approved` from the Draft Queue. The count is used whatever the send outcome: sent, connection request, demo-recorded or failed.

These MUST NOT count:

- **Retry** on a draft that is already approved (an earlier send failed). It is not a new approval.
- Edit, regenerate and skip (reject).
- Approvals made outside the Draft Queue (see §3).

**Acceptance criteria**

- [ ] Given a draft whose send fails after approval, then it still counts.
- [ ] Given an already-approved draft, when the user presses Retry, then the count is unchanged and Retry works at 15.
- [ ] Given a draft is approved on the message review page, then the Draft Queue count is unchanged.

### DQL-3 — Reset at midnight UTC

Approvals are counted per user per UTC date. A new UTC date starts at 0. No job or cron is needed.

**Acceptance criteria**

- [ ] Given 15 approvals on 2026-12-03 UTC, when the user approves at 2026-12-04 00:00:01 UTC, then it is allowed and the count for 2026-12-04 is 1.

### DQL-4 — No overshoot

The check and the increment MUST be one atomic step, so concurrent approvals (two tabs, a card plus bulk) can't exceed 15. If the approval itself then fails (e.g. the draft was already processed or rejected), the slot MUST be given back.

**Acceptance criteria**

- [ ] Given 14 used, when 3 approvals run at the same time, then exactly 1 is approved.
- [ ] Given a slot is taken and approving throws, then the count returns to its previous value.

### DQL-5 — Limit reached on a card

When a card's Approve is refused for the limit:

- The draft MUST stay in its current state, with no approval and no send.
- The API MUST respond **429** with `{ error, code: "draft_queue_daily_limit", limit, used, remaining: 0, resetsAt }`. `resetsAt` is the next 00:00 UTC in ISO 8601.
- The card MUST show: *"Daily limit reached: you've approved 15 of 15 drafts today. You can approve more after 00:00 UTC (in 6h 12m)."*
- If the user had unsaved edits, the edit MAY be saved. It MUST NOT be approved.

**Acceptance criteria**

- [ ] Given 15 used, when Approve is pressed, then the response is 429 with the fields above and the draft's status is unchanged.

### DQL-6 — Limit reached in bulk

Bulk approve MUST approve drafts in queue order only while approvals remain. Drafts beyond the limit are left untouched and reported as `limitSkipped`. Already-approved drafts in the selection are retried as today (DQL-2). The result gains `limitSkipped: number` and `usage: { limit, used, remaining, resetsAt }`.

**Acceptance criteria**

- [ ] Given 12 used and 8 unapproved drafts selected, when Approve (8) runs, then 3 are approved and sent, 5 stay unapproved, and the result has `limitSkipped: 5`.
- [ ] The summary reads e.g. *"Sent 3. 5 not approved: daily limit of 15 reached (resets 00:00 UTC)."*
- [ ] Given 15 used, when bulk runs, then nothing new is approved and no LinkedIn call is made for unapproved drafts.

### DQL-7 — Visible usage

The Draft Queue MUST show *"Approvals today: X / 15 · resets 00:00 UTC"*. At 0 remaining it MUST:

- show a banner saying approvals are paused until 00:00 UTC, and that drafts can still be edited, regenerated and skipped;
- disable the per-card **Approve** / **Save & approve** buttons, but not **Retry**;
- disable the bulk approve button.

The count MUST update after each approval without a full reload. The server enforces the limit regardless of the UI.

**Acceptance criteria**

- [ ] Given 9 used, then the Draft Queue shows "9 / 15".
- [ ] Given 15 used, then the banner is shown, Approve and bulk approve are disabled, and Retry is enabled.

### DQL-8 — Discovery and drafting unaffected

The approval limit MUST NOT affect discovery (DISC-*, INV-5) or draft generation (AI-*).

**Acceptance criteria**

- [ ] Given 15 approvals today, discovery still adds prospects up to the campaign quota.
- [ ] Given 15 approvals today, drafts are still generated (single, bulk and background) and appear in the Draft Queue.

## 6. Invariants touched

- **New INV-10 Draft Queue approval cap.** At most 15 approvals per user per UTC day from the Draft Queue, taken atomically. To be added to `product.md` §3 when this ships.
- **INV-2 / INV-3** unchanged: send still requires a matching approval, and edits still clear it.
- **INV-5** independent: discovery is capped per campaign; this cap is per user on approvals.
- **INV-7** holds: approvals are still audited as `approved`, with `metadata.source = "draft_queue"`.
- **INV-1** holds: the counter is per user.

## 7. Design

### Approach

Today the per-card button calls `/messages/:id/approve` then `/messages/:id/send`. That approve route is shared with the message review page, which must stay unlimited. So:

- The card's Approve switches to calling `POST /api/v1/messages/approve-all` with `{ ids: [id] }` (after the `PATCH` for unsaved edits). The Draft Queue is the only caller of that route.
- The limit lives in **one place**: `approveAndSendDrafts` in `src/modules/outreach/service.ts`, which both Draft Queue buttons now use.
- `/messages/:id/approve` and `/messages/:id/send` stay unchanged, so other pages are unaffected.

### Data model

New table, migration `0011_draft_queue_approval_usage`:

```prisma
/// Draft Queue approvals per user per UTC day (DQL-1).
model DraftApprovalUsage {
  id        String   @id @default(cuid())
  userId    String
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  /// UTC calendar day (utcDateOnly).
  day       DateTime @db.Date
  count     Int      @default(0)
  updatedAt DateTime @updatedAt

  @@unique([userId, day])
}
```

Add `draftApprovalUsage DraftApprovalUsage[]` to `User`. No backfill: today's approvals made before the deploy are not counted.

**Take a slot** (one statement, so it is atomic without a lock, and it works through PgBouncer):

```sql
INSERT INTO "DraftApprovalUsage" ("id", "userId", "day", "count", "updatedAt")
VALUES ($id, $userId, $day, 1, now())
ON CONFLICT ("userId", "day") DO UPDATE
  SET "count" = "DraftApprovalUsage"."count" + 1, "updatedAt" = now()
  WHERE "DraftApprovalUsage"."count" < $limit
RETURNING "count";
```

No row returned means the limit is reached. **Give back** decrements the same `day`, never below 0.

### API

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| POST | `/api/v1/messages/approve-all` | unchanged (`{ campaignId?, ids? }`) | `result` gains `limitSkipped` and `usage` | **429** `{ error, code: "draft_queue_daily_limit", limit, used, remaining, resetsAt }` when `ids` has exactly one unapproved draft and no slot is left |
| GET | `/api/v1/limits/draft-approvals` | — | `{ limit, used, remaining, resetsAt }` | 401 |

### Modules and UI

- **`src/lib/dates.ts`**: add `nextUtcMidnight()`.
- **New `src/modules/limits/draftApprovals.ts`**:
  - `DRAFT_QUEUE_DAILY_APPROVAL_LIMIT`
  - `getDraftApprovalUsage(userId)`
  - `takeApprovalSlot(userId) → { day } | null`
  - `giveBackApprovalSlot(userId, day)`
  - `DraftQueueLimitError`
- **`src/modules/outreach/service.ts`**:
  - `approveMessage` gains an optional `source` that is written to the audit metadata.
  - `approveAndSendDrafts`: for each draft that isn't already approved, take a slot first. With no slot, add it to `limitSkipped` and don't approve or send it. If `approveMessage` throws, give the slot back. Retries don't take a slot. When the call targeted a single draft and it was limit-skipped, throw `DraftQueueLimitError`. Return `limitSkipped` and `usage`.
- **`src/lib/http.ts`**: map `DraftQueueLimitError` to 429 with its fields.
- **New route** `src/app/api/v1/limits/draft-approvals/route.ts`.
- **`src/app/(main)/(app)/drafts/page.tsx`**: load usage server-side and pass it to `DraftQueueBoard`.
- **`src/components/DraftQueue.tsx`**:
  - The card's Approve calls `approve-all` with `{ ids: [id] }`.
  - Add the usage line and the at-limit `Banner`.
  - Disable Approve and bulk approve at 0, but leave Retry enabled.
  - Add `limitSkipped` to the bulk summary.
  - Refresh after each action (the existing `router.refresh()` reloads the usage).

### Background jobs

None. Discovery and drafting jobs are unchanged.

### External providers

No change. Drafts skipped for the limit never reach Unipile.

## 8. Tasks

- [ ] Prisma model `DraftApprovalUsage` + migration `0011_draft_queue_approval_usage`.
- [ ] `nextUtcMidnight` in `src/lib/dates.ts`.
- [ ] `src/modules/limits/draftApprovals.ts`. (DQL-1, DQL-3, DQL-4)
- [ ] Limit in `approveAndSendDrafts`; `source` on `approveMessage`. (DQL-2, DQL-6)
- [ ] 429 mapping in `fromUnknownError`. (DQL-5)
- [ ] `GET /api/v1/limits/draft-approvals`. (DQL-7)
- [ ] Draft Queue UI: route the card through `approve-all`; usage line, banner, disabled states and bulk summary. (DQL-5, DQL-6, DQL-7)
- [ ] `scripts/test-draft-queue-limit.ts` + `npm run test:draft-queue-limit`, using the demo provider. Covers:
  - DQL-1: 15 pass and the 16th is refused; isolation between users.
  - DQL-2: Retry and message-page approvals don't count.
  - DQL-3: yesterday's row doesn't count.
  - DQL-4: concurrent approvals at 14 used; the slot is given back on a throw.
  - DQL-6: bulk split of 3 approved and 5 skipped.
  - DQL-8: discovery and drafting work at 15 used.
- [ ] Manual check on `/drafts`: usage line, banner, disabled buttons, card error text and bulk summary.
- [ ] Re-run `test:messages` and `test:discovery`.
- [ ] Fold back: add INV-10 and a note on SEND-9 in `product.md`, add the route to §5, set this spec to `Implemented`.

## 9. Open questions

Each has a proposed answer, which the requirements above already follow.

- **Q1. Does a failed send give the approval back?** Proposed: no (DQL-2). The limit is on approvals, and a failed draft can be retried without using another one.
- **Q2. If a user edits an approved-but-failed draft, it needs re-approval. Does that count again?** Proposed: yes. It's a new approval of new text (INV-3). It's rare enough not to need special handling.
- **Q3. The message review page can still approve without a limit.** That's by design for now (scope: Draft Queue only). Should it be capped later, or should approving be removed from it?
- **Q4. Should today's approvals made before the deploy count?** Proposed: no backfill, which keeps the migration simple.

## 10. Changelog

- 2026-12-03 — Draft created (as a connection-request limit).
- 2026-12-03 — Rescoped: limit approvals in the Draft Queue only, 15 per UTC day.
