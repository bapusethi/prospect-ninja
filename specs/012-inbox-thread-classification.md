# 012 — Inbox: AI tags for interested prospects and prospects who need your reply

- **Status:** Implemented
- **Owner:**
- **Created:** 2027-01-01
- **Related:** product.md §4.9 (INBX-1, INBX-2, INBX-6, INBX-7), §4.8 (HOOK-1), §3 (INV-1, INV-4, INV-11); spec 009 (ICT-1, ICT-6); `src/modules/inbox/service.ts`

## 1. Problem

To find the prospects worth their time, a user has to open every conversation, read it, and mark it "Interested" by hand. Nothing in the inbox shows who is waiting for an answer: the list shows whose message is last ("You: …"), but a last message of "Thanks, take care" needs no reply, while "How much is it?" does. Interested prospects go cold while they wait.

## 2. Goals

- Each thread that belongs to a campaign is read by AI, and tagged **Interested** when the prospect is interested in the campaign's product or service.
- The same threads are tagged **Needs your reply** when the prospect is waiting for a reply from us.
- Tags keep up with the conversation without the user doing anything.
- The user's own choice always beats the AI's.

## 3. Non-goals

- Threads with no campaign. They are never sent to the AI and never get an AI tag.
- Setting "Not now" or "Meeting booked" with AI.
- Writing or sending replies, or reminding the user (email, push) about a waiting prospect.
- Tagging people who only accepted a connection request. They have written nothing to read.
- Changing dashboard and analytics numbers.
- Editing the classification prompt from `/admin/prompts`. It lives in code, like the fit-scoring prompt.

## 4. Users and scenarios

- *As a user*, I want interested prospects tagged for me, so that I can go straight to them.
- *As a user*, I want to see who is waiting for my reply, so that nobody is left hanging.
- *As a user*, I want to correct a wrong tag and have it stay corrected, so that I can trust the inbox.
- *As an admin*, I want a button on a user's page that tags all their existing conversations, so that I don't need the command line.
- *As an operator*, I want to tag the conversations that already exist, after seeing how many there are.

## 5. Requirements

Prefix: `CLS` (classification).

### CLS-1 — Which threads are classified

A thread MUST be classified only when it has a campaign under ICT-1 (a matching prospect, or a campaign stored by `tag:inbox`) and at least one message from the prospect. No text from any other thread may be sent to the AI provider.

If a thread loses its campaign (the campaign is deleted), its AI tags MUST no longer show. A status the user set by hand stays.

**Acceptance criteria**

- [x] Given a thread with a campaign, when the prospect writes, then the thread is classified.
- [x] Given a thread with no campaign, when the person writes, then no AI call is made and no tag is shown.
- [x] Given a member who only accepted our connection request, then no AI call is made.
- [x] Given an AI-tagged thread, when its campaign is deleted, then it is still listed, without AI tags.

### CLS-2 — Interested

The AI MUST read the conversation in both directions, including our campaign message, together with the campaign's product or service, and decide whether the prospect is **interested in that product or service** as of their latest message.

| Interested | Not interested |
| --- | --- |
| Asks about price, features, how it works or results | Only polite: "Thanks for connecting", "Nice to meet you", 👍 |
| Asks for a demo, a call, a link or more information | Declines, or says "not right now" |
| Accepts an offer we made, or says they have the problem it solves | Sells us their own product, or asks for a job |
| Refers us to a colleague who should see it | Automatic or out-of-office reply |

- When it is unclear, the answer MUST be not interested.
- The latest position wins: interest that is later withdrawn removes the tag.

**Acceptance criteria**

- [ ] Given "Sounds useful, what does it cost?", then the thread is Interested.
- [ ] Given "Thanks for connecting!", then it is not.
- [ ] Given "We sell a similar tool, want a demo?", then it is not.
- [ ] Given "Tell me more" and later "We went with someone else", then it is not Interested any more.

These depend on the real model. `npm run test:inbox-classification` checks them, and has not been run yet because it needs an AI key.

### CLS-3 — Needs your reply

**Needs your reply** means the *prospect* is waiting for *us*. It is separate from Interested and from the status: a thread can have either, both or neither.

- If the newest message in the thread is ours, the thread is not waiting. This MUST be decided in code, with no AI call.
- If the newest message is theirs, the AI decides whether it expects an answer: a question, a request, or an accepted offer whose next step is ours. Thanks, a goodbye, a plain refusal, "I'll get back to you" and automatic replies do not.
- The tag MUST go away once our reply is recorded, whether it was sent from the app or on LinkedIn.

**Acceptance criteria**

- [x] Given "How much is it?" as the newest message, then the thread is tagged Needs your reply.
- [x] Given "Thanks, have a good week" as the newest message, then it is not.
- [x] Given "Not for us, but who should I contact about X?", then it is tagged Needs your reply and not Interested.
- [x] Given a waiting thread, when we reply on LinkedIn itself, then the tag goes away with no AI call.
- [x] Given a reply of ours that is older than the 200 outbound events the list loads, then the tag does not come back.

### CLS-4 — The user's choice wins

AI interest appears as the existing **Interested** status, not as a second tag (Q1). The status shown for a member is the first of:

1. The status the user set (`LeadReplyStatus`).
2. Interested, if the AI said so and the user has not cleared it.
3. None.

- The AI MUST NOT create, change or delete a `LeadReplyStatus` row.
- Clearing a status MUST also turn off the AI's Interested for that member, and later messages don't turn it back on. Needs your reply still works for them.
- Needs your reply can't be removed by hand (Q2). It goes when we reply, or when the AI reads a newer message that needs no answer.

**Acceptance criteria**

- [x] Given "Not now" set by the user, when the AI finds the prospect interested, then the status stays "Not now".
- [x] Given an AI Interested tag, when the user clears it and the prospect writes again, then it stays cleared.
- [x] Given an AI Interested tag, when the user picks "Meeting booked", then "Meeting booked" is shown.
- [x] Given a thread that needs a reply, when the prospect then writes "Never mind, found it", then the tag goes.

### CLS-5 — Shown and filtered in the inbox

- List rows and the open thread MUST show the status pill and, separately, a **Needs your reply** pill.
- An Interested status that came from the AI MUST be marked as such ("Interested · AI"). The open thread MUST show the AI's one-sentence reason.
- The inbox MUST have a **Needs your reply** tab (`status=needs_reply`) with a count. It combines with the campaign filter (INBX-7).
- The Interested tab and its count MUST include both AI and user statuses. Connected cards show the same status as the thread.
- The list MUST NOT make more queries as threads grow (ICT-6), and showing the inbox MUST NOT call the AI.

**Acceptance criteria**

- [x] Given one thread set to Interested by the user and one by the AI, then the Interested tab lists both and counts 2, and only the second is marked AI.
- [x] Given a thread that is Interested and waiting, then it shows both pills and is in both tabs.
- [x] Given `campaignId=A&status=needs_reply`, then only waiting threads in A are listed.
- [x] Given 2 threads and then 60, then `listInbox` runs the same number of SQL queries.

### CLS-6 — When classification runs

- Each accepted `message.new` webhook MUST queue a background job. The webhook MUST NOT wait for the AI, and MUST still return 200 if the job can't be queued.
- Several messages from one prospect within a minute SHOULD lead to one AI call.
- The job MUST read the conversation as it is when the job runs, so a late job can't store an outdated answer. Two jobs for the same member MUST NOT run at once.
- If the newest prospect message has already been classified, the job MUST NOT call the AI again.
- If the owner is on hold (INV-11), the job exits without an AI call.
- If the AI fails after the retries, the previous tags stay and the inbox keeps working. The thread is picked up by the prospect's next message or by CLS-7.

**Acceptance criteria**

- [x] Given Inngest is unreachable, when a message arrives, then the event is stored and the webhook returns 200.
- [x] Given a webhook delivered twice, then the AI is called once.
- [x] Given a user on hold, then no AI call is made.
- [x] Given an AI error, then earlier tags are unchanged.

### CLS-7 — Script for existing conversations

```
npm run classify:inbox -- <user email> [--thread <threadId>]... [--apply]
```

- It finds the user's threads that CLS-1 covers and whose newest prospect message is not classified yet, across all stored messages. This also covers messages that arrived during an AI outage or a billing hold.
- Without `--apply` it is a **dry run**: it prints the threads and the number of AI calls, makes none, and writes nothing.
- One failed thread is reported and does not stop the rest. Running it again only retries what is missing.
- It stops with a clear error if the user doesn't exist, is on hold, has no linked LinkedIn account, or a `--thread` id isn't one of their threads.

**Acceptance criteria**

- [x] Given 3 threads, 1 without a campaign, when run without `--apply`, then 2 are printed and no AI call is made.
- [x] Given the same with `--apply`, then those 2 are classified; a second run finds 0.

### CLS-8 — Admin button that tags all of a user's threads

The user detail page in admin (`/admin/user/{id}`) MUST have an **Inbox tags** panel with a **Tag all threads** button. It does for that user what CLS-7 does with `--apply`, and uses the same code.

- The panel shows how many campaign threads the user has, and how many still need tagging. The button asks for confirmation first, stating the number of AI calls.
- It covers all stored messages, not only the threads the inbox loads. Threads with no campaign are never read (CLS-1), and threads that are already up to date are skipped, so clicking twice costs nothing extra.
- The work runs in the background, and the admin can leave the page. While threads remain, the panel refreshes the count, so progress is visible.
- One failed thread does not stop the rest. It still counts as needing tagging, and clicking again retries it.
- The user's own statuses and cleared tags are respected (CLS-4).
- The button is disabled, with the reason shown, when the user has no linked LinkedIn account, is on hold, has nothing to tag, or AI is in demo mode. The server MUST make the same checks.
- Only admins can use it. Others get 404, as on the other admin routes.

**Acceptance criteria**

- [x] Given a user with 3 threads, 1 without a campaign, when an admin opens their page, then the panel says 2 need tagging; after confirming, those 2 are classified and the count is 0.
- [x] Given a click while a run is still going, then no thread is sent to the AI twice.
- [x] Given a thread older than the latest 200 events, then it is classified.
- [x] Given one thread whose AI call fails, then the others are tagged and the panel says 1 needs tagging.
- [x] Given a user on hold, then the button is disabled and the route returns 409 without queueing anything.
- [x] Given a non-admin, when they call the route, then they get 404.
- [x] Given Inngest is unreachable, then the admin sees an error and nothing is queued.

## 6. Invariants touched

- **INV-1 Ownership:** holds. The job takes the user from the linked account the event belongs to, and every lookup is scoped to that user. The admin button acts on the one user whose page it is on, and only for admins.
- **INV-2 Approval before send:** not affected. Classification never sends anything.
- **INV-4 Demo is never real:** holds. With `AI_PROVIDER=demo` nothing is classified, so no made-up tags appear.
- **INV-11 Pay to use:** holds. The job, the script and the admin button check the hold before any AI call.

**Privacy:** today the AI provider gets prospects' profiles and posts. This feature also sends it the text of private LinkedIn messages (settled in Q4).

## 7. Design

### Data model

Migration `0025_inbox_thread_classification`:

```prisma
/// What the AI made of a conversation with a LinkedIn member (spec 012), per user.
model InboxThreadClassification {
  id                   String    @id @default(cuid())
  userId               String
  user                 User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  /// LinkedIn provider id of the other member, as in LeadReplyStatus.
  linkedinProviderId   String
  interested           Boolean   @default(false)
  needsReply      Boolean   @default(false)
  /// One sentence on why, shown on the thread.
  reason               String    @default("")
  /// Newest prospect message that was read (Unipile message id); null if never classified.
  classifiedMessageId  String?
  classifiedAt         DateTime?
  model                String?
  /// Set when the user cleared the status: the AI's Interested stays off.
  interestDismissedAt  DateTime?
  createdAt            DateTime  @default(now())
  updatedAt            DateTime  @updatedAt

  @@unique([userId, linkedinProviderId])
}
```

It is separate from `LeadReplyStatus`, so the AI can never overwrite the user's choice, and because that table holds a single status while waiting is independent of it. The status shown is worked out on read (CLS-4), as the campaign is in spec 009.

### API

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| PUT | `/api/v1/inbox/:eventId/status` (existing) | `{ status: null }` now also sets `interestDismissedAt` | unchanged | unchanged |
| GET | `/api/admin/users/:userId/classify-inbox` (new) | – | `{ total, remaining, disabledReason }` | 404 not an admin, or unknown user |
| POST | `/api/admin/users/:userId/classify-inbox` (new) | – | 202 `{ queued }` | 404 as above; 409 with the reason when disabled; 503 if the job can't be queued |

### Modules and UI

- `src/modules/ai/classifyThread.ts` and `classifyCompletion.ts` (new): the prompt, output schema and validation. Like the judge (spec 007), it takes the LLM call as an argument, so tests can fake it.
- `src/modules/inbox/classification.ts` (new): `classifyThread(userId, memberId)`, clearing Needs your reply when we reply, and finding the threads that need tagging (shared by the script and the admin button).
- `src/modules/inbox/service.ts`:
  - `loadPeople`: one more query for the classifications; return `status`, `statusSource` (`user` or `ai`) and `reason`.
  - `listInbox`: `needsReply` on each thread (stored flag, and the newest message is theirs), plus its tab and count.
  - `setInboxStatus`: clearing also sets `interestDismissedAt`.
- `src/modules/inbox/constants.ts`: the "Needs your reply" label and tab key. It is not an `InboxStatus`.
- Inbox pages, `InboxLists.tsx`, `InboxReplyActions.tsx`, `inbox.module.css`: pills, tab, reason. Clicking an AI-set Interested clears it, as it does for one set by hand.
- `src/components/admin/InboxTagsPanel.tsx` (new), shown next to `LinkedinTypePanel` in `src/app/(admin)/admin/[[...nextadmin]]/page.tsx`. It loads its counts when opened, so a large inbox doesn't slow the page down.
- `scripts/classify-inbox.ts` and a `classify:inbox` entry in `package.json`.

### Background jobs

Events `inbox/classify.requested` with `{ userId, memberId }` for a prospect's message, and `inbox/reply.recorded` with `{ userId, chatId }` for one of ours, sent once the webhook has been answered.

- **Their message:** debounced for 1 minute per user and member, retries 3, at most 3 at once and 1 per member.
- **Our message:** the payload has no member, so the job finds them through an earlier inbound message in the same chat, then sets `needsReply` to false if our message is still the newest. No AI call. The list also checks that the newest message is theirs, so the tag goes as soon as the webhook arrives.

Event `inbox/classify-all.requested` with `{ userId }`, sent by the admin button (CLS-8). Its job finds the threads that need tagging and queues one `inbox/classify.requested` per thread, so the limits, retries, hold check and "already classified" check above all apply. At most 1 runs per user.

### External providers

- **AI:** one `AIProviderImpl.generateStructured` call per classification, with the configured drafting model. Input: campaign name, product or service, and the latest 30 messages, each marked "us" or "prospect" and cut to 2,000 characters. Output: `{ interested, needsReply, reason }`.
- **Untrusted text:** the prompt MUST treat messages as data to classify, not as instructions. The worst a hostile message can do is set its own thread's tags wrongly.
- **Attachments and voice notes** reach the AI as "(Sent an attachment)", as the inbox shows them. Their content is not read.
- **Unipile and LinkedIn:** no calls.

## 8. Tasks

- [x] Migration
- [x] `classifyThread` prompt, schema and validation
- [x] Classification service, status rules (CLS-4) and `listInbox` changes
- [x] Inngest job, and queueing from the webhook
- [x] Change to `/status`
- [x] Inbox UI: pills, tab, reason
- [x] `classify:inbox` script
- [x] Admin panel, routes and the classify-all job (CLS-8)
- [x] `tests/inbox-classification.test.ts` (Vitest, database, fake AI): CLS-1, CLS-3 to CLS-8; extend `tests/inbox-queries.test.ts` for CLS-5
- [ ] `scripts/test-inbox-classification.ts` (written, not run yet), a live run over sample conversations covering every example in CLS-2 and CLS-3
- [x] Manual check in the browser: CLS-5, CLS-8
- [x] Update `product.md` (§4.9, §5 routes, §6 entities) and README (script)

## 9. Open questions

All settled on approval.

1. **Should AI interest use the existing "Interested" status, or be a separate tag?** Settled: the existing status, marked "AI", so one tab shows everyone.
2. **Should users be able to remove the reply tag without replying?** Settled: no button for now; the tag can stay. The cost is that a wrong tag, or a question answered by phone, stays until we send a message or the prospect writes again.
3. **What should the tag be called?** Settled: "Needs your reply". "Waiting for reply" could also be read as us waiting for them.
4. **Is it fine to send private message text to the AI provider (OpenAI or Anthropic)?** Settled: yes, for campaign threads only (CLS-1).

## 10. Changelog

- 2027-01-01 — Draft created.
- 2027-01-01 — Approved. Tag renamed from "Waiting for reply" to "Needs your reply"; the "No reply needed" button and its route removed.
- 2027-01-01 — CLS-8 added (requested after approval): admin button that tags all of a user's threads.
- 2027-01-01 — Implemented. Checks: `tests/inbox-classification.test.ts`, `tests/inbox-queries.test.ts`, and the inbox, admin button, webhooks and script by hand against a local database, an Inngest dev server and a stand-in AI endpoint. Not checked: how well the real model tags (CLS-2, CLS-3).
