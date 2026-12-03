# 001 — Daily connection request limit

- **Status:** Draft
- **Owner:**
- **Created:** 2026-12-03
- **Related:** product.md §3 (INV-2, INV-4, INV-5, INV-7), §4.6 (SEND-5, SEND-6, SEND-7, SEND-9, SEND-10), §4.11 (LOUT-4), §7 (NFR-4)

## 1. Problem

Today a user can send an unlimited number of LinkedIn connection requests per day. When a prospect is not yet a 1st-degree connection, `Send` goes out through Unipile as a connection request with the message as its note (SEND-6), and "Approve & send" can push a whole queue of them in one go (SEND-9). LinkedIn restricts or flags accounts that send too many invitations in a short period, and the account at risk is the user's own.

We cap discovery at 15 prospects per campaign per day (INV-5), but nothing caps what actually leaves the app. With several campaigns, or an old backlog of drafts, a user can easily send far more than 15 invitations in a day.

## 2. Goals

- A user sends **at most 15 LinkedIn connection requests per UTC day** through Prospect Ninja, across all their campaigns.
- The count resets at **00:00 UTC** every day.
- The cap holds under concurrency (two tabs, bulk send plus single send, retries): it can never be exceeded, even by one.
- Users can see how many requests they have used today, how many remain, and when the count resets.
- Prospect discovery and draft generation are **not affected**.

## 3. Non-goals

- Changing the discovery cap (INV-5) or how many prospects are found per day.
- Limiting AI draft generation, regeneration, edits, approvals or rejections.
- Limiting direct messages to existing 1st-degree connections, or inbox replies (INBX-3).
- Per-user or per-plan configurable limits, weekly limits, or warm-up schedules.
- Scheduling or auto-queuing sends for the next day once the limit is reached.
- Counting connection requests the user sends outside the app (directly on LinkedIn).

## 4. Users and scenarios

- *As a user*, I want the app to stop me before I send more than 15 connection requests in a day, so that my LinkedIn account isn't restricted.
- *As a user*, I want to see "9 of 15 connection requests used today, resets at 00:00 UTC", so that I can plan which prospects to send to.
- *As a user* who hit the limit, I want my approved messages to stay approved and in the queue, so that I can send them tomorrow without approving them again.
- *As a user* who hit the limit, I still want to message people I'm already connected with, and to keep discovering prospects and generating drafts.

## 5. Requirements

Prefix: `CRL` (connection request limit).

### CRL-1 — Daily cap

The system MUST NOT send more than **15** LinkedIn connection requests per user per UTC calendar day. The limit is defined once as a constant (`DAILY_CONNECTION_REQUEST_LIMIT = 15`) and applies to the user across all campaigns and send paths.

**Acceptance criteria**

- [ ] Given a user has sent 15 connection requests today, when they send to a 16th prospect who is not a 1st-degree connection, then no request is sent to LinkedIn and the send fails with the limit error (CRL-6).
- [ ] Given a user has sent 14 today, when they send to one more non-connected prospect, then it is sent and today's count becomes 15.
- [ ] Given two users, when user A reaches 15, then user B's sends are unaffected.
- [ ] Given a user's 15 requests are spread over three campaigns, then the 16th is refused regardless of which campaign it belongs to.

### CRL-2 — What counts

A send counts toward the limit only when a **real** connection request is delivered to LinkedIn, i.e. the provider reports `kind = "invitation"` and the message becomes `invitation_sent`.

The following MUST NOT count:

- Direct messages to 1st-degree connections (`kind = "message"`, status `sent`).
- Demo-provider sends (`demo_recorded`), consistent with INV-4.
- Failed sends: provider error, expired session, note over 300 characters, request already pending.
- "Mark as sent" (SEND-10) and lead outreach "Mark as sent" (LOUT-4): the app didn't send them.
- Discovery, draft generation and regeneration, edits, approvals and rejections.
- Inbox replies.

**Acceptance criteria**

- [ ] Given a 1st-degree prospect, when the message is sent, then today's count is unchanged.
- [ ] Given the demo provider, when a message is sent, then today's count is unchanged.
- [ ] Given Unipile returns an error from the invitation call, then today's count is unchanged.
- [ ] Given a note over 300 characters or a pending request, then the send fails as it does today (SEND-6) and the count is unchanged.
- [ ] Given a message is marked as sent manually, then the count is unchanged.

### CRL-3 — Reset at midnight UTC

The count is kept per user per UTC date. A new UTC date MUST start at 0 with no job or cron involved. The day a request counts toward is the UTC date at the moment its slot is reserved (CRL-4).

**Acceptance criteria**

- [ ] Given 15 requests were sent on 2026-12-03 (UTC), when the user sends at 2026-12-04 00:00:01 UTC, then it is allowed and the count for 2026-12-04 is 1.
- [ ] Given a user in UTC-8 sends at 17:00 local time (01:00 UTC the next day), then it counts toward the next UTC day.

### CRL-4 — Enforced atomically

The check and the increment MUST be one atomic step, so that concurrent sends can't both see "14 used" and both send. The slot is reserved immediately before the provider's connection request call and released if that call fails. A request that may have reached LinkedIn is never released.

**Acceptance criteria**

- [ ] Given 14 used, when 5 connection-request sends for the same user run concurrently, then exactly 1 is sent and 4 fail with the limit error.
- [ ] Given a reservation was made and the provider call throws, then the reservation is released and the count returns to its previous value.
- [ ] Given a reservation was made on day D and the release happens after midnight, then day D is decremented, not day D+1.

### CRL-5 — Limit only blocks connection requests

Whether a send is a connection request is known only after the Unipile profile lookup (SEND-6). The limit MUST be checked at that point, so that messages to 1st-degree connections are still sent after the limit is reached.

**Acceptance criteria**

- [ ] Given 15 used, when the user sends to a 1st-degree connection, then the message is sent (`sent`).
- [ ] Given 15 used, when a prospect has a request already pending, then the existing "already pending" error is shown, not the limit error.

### CRL-6 — Limit-reached outcome

When the limit blocks a send:

- The message MUST stay `approved` with its approval intact (retryable, like an expired session today), so it can be sent on a later day without re-approval. INV-2 and INV-3 are unchanged.
- A `send_failed` audit event MUST be written with `metadata.reason = "daily_connection_limit"`, the limit, the count used and `resetsAt` (INV-7).
- The API MUST respond **429** with `{ error, code: "daily_connection_limit", limit, used, remaining: 0, resetsAt }`, where `resetsAt` is the next 00:00 UTC as ISO 8601.
- The error text MUST say the limit, that it resets at 00:00 UTC, and that the message stays approved. For example: *"Daily limit reached: you've sent 15 of 15 connection requests today. The limit resets at 00:00 UTC (in 6h 12m). This message stays approved, so you can send it then."*

**Acceptance criteria**

- [ ] Given the limit is reached, when Send is pressed, then the response is 429 with the fields above and the message status is still `approved` with the same `approvedBodyHash`.
- [ ] Given the limit is reached, then a `send_failed` audit event with `reason = daily_connection_limit` exists for the message.
- [ ] Given the next UTC day, when Send is pressed on the same message, then it sends without re-approval.

### CRL-7 — Bulk approve & send

"Approve & send" (SEND-9) MUST respect the limit. Once a send in the batch is refused for the limit, the rest of the batch MUST NOT call LinkedIn, and MUST NOT approve drafts it didn't send. They are reported as deferred. The result adds `deferred: number` and `limit: { limit, used, remaining, resetsAt }`.

**Acceptance criteria**

- [ ] Given 12 used and 10 non-connected drafts selected, when "Approve & send" runs, then 3 are sent, the 4th hits the limit and is reported as deferred (still approved), the remaining 6 are deferred with no LinkedIn call and stay in their current state, and the result is `{ sent: 3, deferred: 7, … }`.
- [ ] The UI summary reads e.g. *"Sent 3. 7 not sent: daily connection request limit reached (resets 00:00 UTC)."*

### CRL-8 — Visible usage

Users MUST be able to see today's usage wherever they send: the draft queue (`/drafts`), the send page (`/send`) and the message review page (`/prospects/:id/message`). Show *"Connection requests today: X / 15 · resets 00:00 UTC"*. At 0 remaining, show a warning banner that new connection requests are paused until reset, and that messages to existing connections still send. Send buttons stay enabled, because a 1st-degree message can still go out (CRL-5).

`GET /api/v1/limits/connection-requests` MUST return `{ limit, used, remaining, resetsAt }` for the session user (INV-1).

**Acceptance criteria**

- [ ] Given 9 used, then `/drafts` shows "9 / 15" and the API returns `{ limit: 15, used: 9, remaining: 6, resetsAt: "<next 00:00 UTC>" }`.
- [ ] Given 15 used, then the warning banner is shown on all three pages.
- [ ] After a successful single or bulk send, the displayed count updates without a full page reload.
- [ ] Unauthenticated requests to the API get 401.

### CRL-9 — Discovery and drafting unaffected

Reaching the connection request limit MUST NOT change discovery (DISC-*, INV-5) or draft generation (AI-*).

**Acceptance criteria**

- [ ] Given 15 connection requests used today, when the user runs discovery, then prospects are added up to the campaign's own discovery quota.
- [ ] Given 15 used, when the user generates or regenerates drafts (single, bulk or background), then they are generated normally.
- [ ] Given 15 used, the user can still edit, approve and reject drafts.

## 6. Invariants touched

- **New INV-10 Daily connection request cap.** At most 15 LinkedIn connection requests per user per UTC day, reserved atomically before the provider call. To be added to `product.md` §3 when this ships.
- **INV-2 / INV-3** unchanged: a limit-blocked message keeps its approval; any edit still clears it.
- **INV-4** holds: demo sends are not counted as real requests.
- **INV-5** independent: the discovery cap is per campaign and counts prospects found; this cap is per user and counts requests sent.
- **INV-7** holds: limit refusals are audited as `send_failed`.
- **INV-1** holds: the counter and the usage API are scoped to the session user.

## 7. Design

### Data model

New table, migration `0011_connection_request_usage`:

```prisma
/// Connection requests sent per user per UTC day (CRL-1). A row per day with activity.
model ConnectionRequestUsage {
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

Add `connectionRequestUsage ConnectionRequestUsage[]` to `User`.

**Why a counter table rather than counting audit events.** Counting `invitation_sent` audit events since midnight is read-only and simple, but check-then-send is racy (CRL-4). A counter row with a conditional increment makes the check and the reservation one statement, without holding an interactive transaction open across a slow Unipile call.

**Backfill.** The migration seeds today's rows from `MessageAuditEvent` (`action = 'invitation_sent'`, `createdAt >= current UTC date`), joined through `OutreachMessage → Campaign` for `userId`, so requests sent earlier on deploy day count.

**Reserve** (single statement, safe through PgBouncer, no interactive transaction):

```sql
INSERT INTO "ConnectionRequestUsage" ("id", "userId", "day", "count", "updatedAt")
VALUES ($id, $userId, $day, 1, now())
ON CONFLICT ("userId", "day") DO UPDATE
  SET "count" = "ConnectionRequestUsage"."count" + 1, "updatedAt" = now()
  WHERE "ConnectionRequestUsage"."count" < $limit
RETURNING "count";
```

No row returned means the limit is reached. **Release** decrements the reservation's own `day`, floored at 0:

```sql
UPDATE "ConnectionRequestUsage" SET "count" = "count" - 1, "updatedAt" = now()
WHERE "userId" = $userId AND "day" = $day AND "count" > 0;
```

**Failure modes.** If the process dies between reserve and the provider call, the day over-counts by one, which errs on the safe side for the account. If Unipile accepts the request but our status update fails, the slot stays used, which is correct because LinkedIn got the request.

### API

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| GET | `/api/v1/limits/connection-requests` | — | `{ limit, used, remaining, resetsAt }` | 401 |
| POST | `/api/v1/messages/:id/send` | — | unchanged | **429** `{ error, code: "daily_connection_limit", limit, used, remaining, resetsAt }` (new); existing 400s unchanged |
| POST | `/api/v1/messages/approve-all` | unchanged | `result` gains `deferred: number` and `limit: { limit, used, remaining, resetsAt }` | unchanged |

### Modules and UI

- **`src/lib/dates.ts`**: add `nextUtcMidnight(date = new Date())`.
- **New `src/modules/limits/connectionRequests.ts`**:
  - `DAILY_CONNECTION_REQUEST_LIMIT = 15`
  - `getConnectionRequestUsage(userId) → { limit, used, remaining, resetsAt }`
  - `reserveConnectionRequest(userId) → { day } | null` (reserve SQL above)
  - `releaseConnectionRequest(userId, day)` (release SQL above)
  - `class DailyConnectionLimitError extends Error` carrying `{ limit, used, resetsAt }`
- **`src/modules/integrations/types.ts`**:
  - `SendInput` gains an optional `invitationGate: { reserve(): Promise<boolean>; release(): Promise<void> }`.
  - `SendResult` gains `limitReached?: boolean`.
- **`src/modules/integrations/unipileProvider.ts`**: after the 1st-degree, pending and note-length checks, and immediately before `sendRelationRequest`, call `invitationGate.reserve()`. If it returns false, return `{ ok: false, retryable: true, limitReached: true, resolvedProviderId, error }`. If `sendRelationRequest` throws, call `release()` and then return `failure(...)`. Order matters: pending and too-long notes keep their own errors (CRL-5).
- **`src/modules/outreach/service.ts`**:
  - `sendMessage` builds the gate from `reserveConnectionRequest` / `releaseConnectionRequest` for this user, and passes it to the provider. Demo and HeyReach ignore it.
  - On `limitReached`, keep the message approved (already the case for `retryable`), write a `send_failed` audit event with `reason: "daily_connection_limit"`, `limit`, `used` and `resetsAt`, then throw `DailyConnectionLimitError`.
  - `approveAndSendDrafts` catches `DailyConnectionLimitError`, counts that item and every remaining item as `deferred`, and stops the loop before any further approve or send. It returns `deferred` and `limit`.
- **`src/lib/http.ts`**: `fromUnknownError` maps `DailyConnectionLimitError` to 429 with `code` and the limit fields.
- **New route** `src/app/api/v1/limits/connection-requests/route.ts`.
- **New component** `src/components/ConnectionRequestUsage.tsx`: the usage line and the at-limit warning `Banner`. It takes the initial usage from the server page and refreshes after sends (a `router.refresh()` or a refetch of the usage API).
- **Pages**: `/drafts`, `/send` and `/prospects/[id]/message` load `getConnectionRequestUsage` server-side and render the component.
- **`DraftQueue.tsx`, `SendQueue.tsx`, `MessageReview.tsx`**: show the 429 message as-is, add the deferred count to the bulk summary (CRL-7), and refresh usage after sends.

### Background jobs

None. The reset is implicit in the UTC-day key (CRL-3). Discovery and draft Inngest functions are unchanged (CRL-9).

### External providers

- **Unipile**: the gate sits between `getProfile` and `sendRelationRequest`. The profile lookup still happens before the limit is checked, because only it tells us whether the send is a message or an invitation. In bulk sends, CRL-7 stops further lookups once the limit is hit.
- **Demo**: never calls the gate, so it never counts (INV-4).
- **HeyReach**: a stub that throws today. If implemented later, it MUST call the gate before any invitation.

## 8. Tasks

- [ ] Prisma model `ConnectionRequestUsage` + migration `0011_connection_request_usage` with backfill of today's `invitation_sent` events.
- [ ] `nextUtcMidnight` in `src/lib/dates.ts`.
- [ ] `src/modules/limits/connectionRequests.ts`: constant, usage, reserve, release, error class. (CRL-1, CRL-3, CRL-4)
- [ ] `invitationGate` on `SendInput` and `limitReached` on `SendResult`; wire the gate into the Unipile provider at the right point. (CRL-4, CRL-5)
- [ ] `sendMessage`: build the gate, audit the refusal, throw `DailyConnectionLimitError`. (CRL-2, CRL-6)
- [ ] `approveAndSendDrafts`: stop at the limit, report `deferred` and `limit`. (CRL-7)
- [ ] `fromUnknownError` 429 mapping. (CRL-6)
- [ ] `GET /api/v1/limits/connection-requests`. (CRL-8)
- [ ] `ConnectionRequestUsage` component on `/drafts`, `/send` and the message review page; bulk summary and post-send refresh. (CRL-8)
- [ ] `scripts/test-connection-limit.ts` + `npm run test:connection-limit`. Uses a fake provider that returns `kind: "invitation"` and calls the gate, so no Unipile calls are needed. Covers:
  - CRL-1: 15 pass and the 16th fails; isolation between users.
  - CRL-2: 1st-degree, demo, provider error and mark-sent don't count.
  - CRL-3: a row for yesterday doesn't affect today.
  - CRL-4: 5 concurrent sends at 14 used give exactly 1 success; release on throw.
  - CRL-6: status stays `approved`, the audit event exists, and the error has `code`.
  - CRL-7: bulk deferral counts and drafts left unapproved.
  - CRL-9: discovery and draft generation work at 15 used.
- [ ] Manual check with a real Unipile account: the usage line, the at-limit banner, and the 429 text on all three pages. (CRL-8)
- [ ] Re-run `test:messages` and `test:discovery` to confirm no regressions.
- [ ] Fold back: add INV-10 to `product.md` §3; add a pointer to CRL in SEND-6 and SEND-9; add the usage route to §5 and the model to §6. Set this spec to `Implemented`. Add a README note.

## 9. Open questions

Each has a proposed answer, which the requirements above already follow. Confirm or change before setting `Status: Approved`.

- **Q1. Should "Mark as sent" count?** Proposed: no (CRL-2). The app didn't send it, and the user may have sent a plain message. Counting it would penalise people who send by hand.
- **Q2. Should the limit be configurable (per user, or by env var)?** Proposed: a fixed constant of 15 for now, with no env var. Revisit if plans or tiers are introduced.
- **Q3. In bulk sends, should 1st-degree messages after the limit still go out?** Proposed: no. Stop the batch (CRL-7) to avoid more LinkedIn profile lookups. Users can still send those one by one, where CRL-5 allows them.
- **Q4. Should the UI show the reset time in the user's local time as well as UTC?** Proposed: show "00:00 UTC" plus a relative countdown ("in 6h 12m"). That's unambiguous and needs no time-zone setting.
- **Q5. Should lead outreach (`connection_request` type) be limited?** Proposed: not now. It is tracked only and never sent by the app (LOUT-4). If product.md Q3 makes it sendable, it MUST go through the same gate.

## 10. Changelog

- 2026-12-03 — Draft created.
