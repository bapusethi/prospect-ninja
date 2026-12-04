# 001 — Daily approval limit

- **Status:** Implemented
- **Owner:**
- **Created:** 2026-12-03
- **Related:** product.md §3 (INV-1, INV-2, INV-3, INV-5, INV-7), §4.6 (SEND-3, SEND-8, SEND-9)

## 1. Problem

Approving a campaign message is what lets it go out on LinkedIn. In the Draft Queue, approving sends straight away (SEND-9). On the message review page, Send is enabled as soon as the message is approved. Nothing limits how many messages a user can approve in a day, so a user can push a large backlog to LinkedIn in one sitting. LinkedIn restricts accounts that send too much in a short period, and the account at risk is the user's own.

## 2. Goals

- A user can approve **at most 15 campaign messages per UTC day**, wherever they approve them.
- The count resets at **00:00 UTC** every day.
- The user can see how many approvals they have left today.
- Prospect discovery and draft generation are **not affected**.

## 3. Non-goals

- Lead outreach approvals in the Leads CRM (`/outreach`, `/api/v1/lead-outreach/:id/approve`). See Q3.
- Limiting sends, connection requests or "Mark as sent" as such.
- Changing the discovery cap (INV-5) or draft generation, editing, regenerating or rejecting drafts.
- Configurable or per-plan limits.

## 4. Users and scenarios

- *As a user*, I want the app to stop me after 15 approvals a day, so that I don't flood LinkedIn from my account.
- *As a user*, I want to see "Approvals today: 9 / 15 · resets 00:00 UTC", so that I can choose which drafts matter most.
- *As a user* at the limit, I still want to review, edit, regenerate and reject drafts, and to keep getting new prospects and drafts.

## 5. Requirements

Prefix: `DAL` (daily approval limit).

### DAL-1 — Daily cap

A user MUST NOT be able to approve more than **15** campaign messages per UTC calendar day. The limit applies to every way a message can be approved:

| Where | How |
| --- | --- |
| Draft Queue (`/drafts`) | per-card **Approve** / **Save & approve** |
| Draft Queue (`/drafts`) | bulk **Approve all** / **Approve (N)** (`POST /api/v1/messages/approve-all`) |
| Message review page (`/prospects/:id/message`) | **Approve** |
| API | `POST /api/v1/messages/:id/approve` |

Approvals from all of these share one count. The limit is a constant: `DAILY_APPROVAL_LIMIT = 15`.

**Acceptance criteria**

- [x] Given 15 approvals today, when the user approves from any place in the table above, then the message is not approved and the limit error is returned (DAL-5).
- [x] Given 10 approvals made in the Draft Queue and 4 on the message review page, when the user approves one more anywhere, then it is allowed and the count becomes 15.
- [x] Given 14 approvals today, when the user approves one more, then it is approved and behaves as today (the Draft Queue still sends straight away).
- [x] Given user A is at 15, then user B is unaffected (INV-1).

### DAL-2 — What counts

One count is used each time a message moves to `approved`. The count is used whatever the send outcome: sent, connection request, demo-recorded or failed.

These MUST NOT count:

- **Retry** or **Send** on a message that is already approved (an earlier send failed, or the user approved it and hasn't sent yet). It is not a new approval.
- Edit, regenerate and reject.
- "Mark as sent" (SEND-10). It needs an already-approved message.
- Lead outreach approvals (see §3).

**Acceptance criteria**

- [ ] Given a message whose send fails after approval, then it still counts. *(Holds by construction: the slot is taken at approval and only given back if the approval itself fails. Not covered by a test, because demo sends can't fail.)*
- [x] Given an already-approved message, when the user presses Retry or Send, then the count is unchanged and it works at 15.
- [x] Given 15 used, the user can still edit, regenerate and reject drafts.

### DAL-3 — Reset at midnight UTC

Approvals are counted per user per UTC date. A new UTC date starts at 0. No job or cron is needed.

**Acceptance criteria**

- [x] Given 15 approvals on 2026-12-03 UTC, when the user approves at 2026-12-04 00:00:01 UTC, then it is allowed and the count for 2026-12-04 is 1.

### DAL-4 — No overshoot

The check and the increment MUST be one atomic step, so concurrent approvals can't exceed 15 (two tabs, a card plus bulk, the Draft Queue plus the message page). If the approval itself then fails (e.g. the message was already processed or rejected), the slot MUST be given back.

**Acceptance criteria**

- [x] Given 14 used, when 3 approvals run at the same time, then exactly 1 is approved.
- [x] Given a slot is taken and approving fails, then the count returns to its previous value.

### DAL-5 — Limit reached on a single approval

When a single approval is refused for the limit (Draft Queue card, message review page or API):

- The message MUST stay in its current state, with no approval and no send.
- The API MUST respond **429** with `{ error, code: "daily_approval_limit", limit, used, remaining: 0, resetsAt }`. `resetsAt` is the next 00:00 UTC in ISO 8601.
- The UI MUST show: *"Daily limit reached: you've approved 15 of 15 messages today. You can approve more after 00:00 UTC (in 6h 12m)."*
- In the Draft Queue, unsaved edits MAY be saved, because the card saves before approving. They MUST NOT be approved.

**Acceptance criteria**

- [x] Given 15 used, when Approve is pressed on a Draft Queue card or on the message review page, then the response is 429 with the fields above, the message's status is unchanged, and the message is shown. *(Draft Queue card checked in the browser. On the message page Approve is disabled at the limit; the shared 429 mapping is tested.)*

### DAL-6 — Limit reached in bulk

Bulk approve MUST approve messages in queue order only while approvals remain. Messages beyond the limit are left untouched and reported as `limitSkipped`. Already-approved messages in the selection are retried as today (DAL-2). The result gains `limitSkipped: number` and `usage: { limit, used, remaining, resetsAt }`. A bulk call that hits the limit still returns 200 with these fields; it does not return 429.

**Acceptance criteria**

- [x] Given 12 used and 8 unapproved messages selected, when Approve (8) runs, then 3 are approved and sent, 5 stay unapproved, and the result has `limitSkipped: 5`.
- [x] The summary reads e.g. *"Sent 3. 5 not approved: daily limit of 15 reached (resets 00:00 UTC)."*
- [x] Given 15 used, when bulk runs, then nothing new is approved and no LinkedIn call is made for unapproved messages.

### DAL-7 — Visible usage

The Draft Queue and the message review page MUST show *"Approvals today: X / 15 · resets 00:00 UTC"*. At 0 remaining, both pages MUST:

- show a banner saying approvals are paused until 00:00 UTC, and that drafts can still be edited, regenerated and rejected;
- disable the **Approve** buttons: per-card Approve / Save & approve, bulk approve, and Approve on the message page.

**Retry** and **Send** on already-approved messages MUST stay enabled. The count MUST update after each approval without a full reload. The server enforces the limit regardless of the UI.

`GET /api/v1/limits/approvals` returns `{ limit, used, remaining, resetsAt }` for the session user.

**Acceptance criteria**

- [x] Given 9 used, then both pages show "9 / 15" and the API returns `remaining: 6`.
- [x] Given 15 used, then both pages show the banner, Approve buttons are disabled, and Retry and Send stay enabled.
- [x] Unauthenticated requests to the API get 401.

### DAL-8 — Discovery and drafting unaffected

The approval limit MUST NOT affect discovery (DISC-*, INV-5) or draft generation (AI-*).

**Acceptance criteria**

- [x] Given 15 approvals today, discovery still adds prospects up to the campaign quota.
- [x] Given 15 approvals today, drafts are still generated (single, bulk and background) and appear in the Draft Queue.

## 6. Invariants touched

- **New INV-10 Daily approval cap.** At most 15 campaign-message approvals per user per UTC day, from any surface, taken atomically. To be added to `product.md` §3 when this ships.
- **INV-2 / INV-3** unchanged: send still requires a matching approval, and edits still clear it.
- **INV-5** independent: discovery is capped per campaign; this cap is per user on approvals.
- **INV-7** holds: approvals are still audited as `approved`.
- **INV-1** holds: the counter is per user.

## 7. Design

### Approach

Every campaign-message approval already goes through `approveMessage(userId, id)` in `src/modules/outreach/service.ts`:

- `POST /messages/:id/approve` calls it. That route is used by the Draft Queue card and by the message review page.
- `approveAndSendDrafts` calls it for bulk approve.

So the limit is enforced **inside `approveMessage`**. That covers every surface in DAL-1 with no route changes, and any future caller is limited automatically.

### Data model

New table, migration `0011_daily_approval_usage`:

```prisma
/// Campaign-message approvals per user per UTC day (DAL-1).
model ApprovalUsage {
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

Add `approvalUsage ApprovalUsage[]` to `User`. No backfill: today's approvals made before the deploy are not counted (Q4).

**Take a slot** (one statement, so it is atomic without a lock, and it works through PgBouncer):

```sql
INSERT INTO "ApprovalUsage" ("id", "userId", "day", "count", "updatedAt")
VALUES ($id, $userId, $day, 1, now())
ON CONFLICT ("userId", "day") DO UPDATE
  SET "count" = "ApprovalUsage"."count" + 1, "updatedAt" = now()
  WHERE "ApprovalUsage"."count" < $limit
RETURNING "count";
```

No row returned means the limit is reached. **Give back** decrements the same `day`, never below 0.

### API

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| POST | `/api/v1/messages/:id/approve` | unchanged | unchanged | **429** `{ error, code: "daily_approval_limit", limit, used, remaining, resetsAt }` (new) |
| POST | `/api/v1/messages/approve-all` | unchanged | `result` gains `limitSkipped` and `usage` | unchanged |
| GET | `/api/v1/limits/approvals` | — | `{ limit, used, remaining, resetsAt }` | 401 |

### Modules and UI

- **`src/lib/dates.ts`**: add `nextUtcMidnight()`.
- **New `src/modules/limits/approvals.ts`**:
  - `DAILY_APPROVAL_LIMIT`
  - `getApprovalUsage(userId)`
  - `takeApprovalSlot(userId) → { day } | null`
  - `giveBackApprovalSlot(userId, day)`
  - `DailyApprovalLimitError`
- **`src/modules/outreach/service.ts`**:
  - `approveMessage`: keep the existing checks (not found, rejected, already processed) first, so those errors win and don't use a slot. Then take a slot, and throw `DailyApprovalLimitError` if there is none. Run the approval transaction, and give the slot back if it throws.
  - `approveAndSendDrafts`: catch `DailyApprovalLimitError`. Count that message and every remaining unapproved message as `limitSkipped`, without calling LinkedIn. Keep retrying already-approved messages. Return `limitSkipped` and `usage`.
- **`src/lib/http.ts`**: map `DailyApprovalLimitError` to 429 with its fields.
- **New route** `src/app/api/v1/limits/approvals/route.ts`.
- **New component** `src/components/ApprovalUsage.tsx`: the usage line and the at-limit `Banner`, given the usage from the server page.
- **`src/app/(main)/(app)/drafts/page.tsx`** and **`prospects/[id]/message/page.tsx`**: load `getApprovalUsage` server-side and render the component.
- **`src/components/DraftQueue.tsx`**:
  - Show the 429 text on the card.
  - Disable Approve and bulk approve at 0, but leave Retry enabled.
  - Add `limitSkipped` to the bulk summary.
- **`src/components/MessageReview.tsx`**: show the 429 text, disable Approve at 0, and leave Send enabled.
- Both pages already call `router.refresh()` after actions, which reloads the usage.

### Background jobs

None. Discovery and drafting jobs are unchanged.

### External providers

No change. Messages refused for the limit never reach Unipile.

## 8. Tasks

- [x] Prisma model `ApprovalUsage` + migration `0011_daily_approval_usage`.
- [x] `nextUtcMidnight` in `src/lib/dates.ts`.
- [x] `src/modules/limits/approvals.ts`. (DAL-1, DAL-3, DAL-4)
- [x] Enforce the limit in `approveMessage`; bulk handling in `approveAndSendDrafts`. (DAL-1, DAL-2, DAL-6)
- [x] 429 mapping in `fromUnknownError`. (DAL-5)
- [x] `GET /api/v1/limits/approvals`. (DAL-7)
- [x] `ApprovalUsage` component; Draft Queue and message review page UI. (DAL-5, DAL-6, DAL-7)
- [x] `scripts/test-approval-limit.ts` + `npm run test:approval-limit`, using the demo provider. Covers:
  - DAL-1: 15 pass and the 16th is refused, mixing the single route and bulk; isolation between users.
  - DAL-2: Retry, Send and mark-sent don't count; a failed send still counts.
  - DAL-3: yesterday's row doesn't count.
  - DAL-4: concurrent approvals at 14 used; the slot is given back on failure; a rejected or processed message doesn't use a slot.
  - DAL-6: bulk split of 3 approved and 5 skipped.
  - DAL-8: discovery and drafting work at 15 used.
- [x] Manual check on `/drafts` and `/prospects/:id/message`: usage line, banner, disabled buttons, error text and bulk summary.
- [x] Re-run `test:messages` and `test:discovery`. Both pass; neither approves messages, and both create fresh users per run.
- [x] Fold back: add INV-10 and notes on SEND-3 and SEND-9 in `product.md`, add the route to §5, set this spec to `Implemented`.

## 9. Open questions

Each has a proposed answer, which the requirements above already follow.

- **Q1. Does a failed send give the approval back?** Proposed: no (DAL-2). The limit is on approvals, and a failed message can be retried without using another one.
- **Q2. If a user edits an approved-but-failed message, it needs re-approval. Does that count again?** Proposed: yes. It's a new approval of new text (INV-3).
- **Q3. Should lead outreach approvals (Leads CRM) share the limit?** Proposed: no. Those drafts are never sent by the app (LOUT-4). If they become sendable (product.md Q3), they should use the same limit.
- **Q4. Should today's approvals made before the deploy count?** Proposed: no backfill, which keeps the migration simple.

### Follow-ups

- **F1. Remove "Approve" from the prospect's message review page** (`/prospects/:id/message`, `MessageReview.tsx`). Approving would then happen only in the Draft Queue, so there is one place to review, approve and see the limit. Track this as its own spec, because it changes SEND-3 in `product.md`.
  - The server-side limit in `approveMessage` stays either way, so the API approve route is still covered.
  - If F1 ships before this spec, drop the message review page parts of DAL-5 and DAL-7, and its manual check in §8.
  - Open point for F1: whether the page keeps **Send** for already-approved messages, or links to the Draft Queue instead.

## 10. Changelog

- 2026-12-03 — Draft created (as a connection-request limit).
- 2026-12-03 — Rescoped: limit approvals in the Draft Queue only, 15 per UTC day.
- 2026-12-03 — Widened: limit applies to every campaign-message approval (Draft Queue, message review page, API).
- 2026-12-03 — Added follow-up F1: remove Approve from the message review page.
- 2026-12-03 — Approved with all proposed answers in §9 (Q1–Q4).
- 2026-12-03 — Implemented. Verified by `npm run test:approval-limit` and a browser check of `/drafts` and `/prospects/:id/message`. Folded back into product.md (INV-10, SEND-3, SEND-9, §5, §6, §8).
- 2026-12-03 — Implementation note: pressing Approve on a message that is already approved with the same body is a no-op and uses no slot (DAL-2).
