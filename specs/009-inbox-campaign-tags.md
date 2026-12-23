# 009 — Inbox: campaign tag, filter and backfill script

- **Status:** Implemented
- **Owner:**
- **Created:** 2026-12-22
- **Related:** product.md §4.9 (INBX-1, INBX-2, INBX-4, INBX-5), §3 (INV-1, INV-6); `src/modules/inbox/service.ts`

## 1. Problem

A user running several campaigns can't tell from the inbox list which campaign a conversation came from, and can't narrow the inbox to one campaign.

The inbox already looks up a campaign name by matching the member's LinkedIn provider id to a prospect (`loadPeople`), but it is only shown on the open thread and on Connected cards. Some threads get no campaign at all: the prospect's provider id was never saved (for example a RocketReach prospect whose message was sent by hand and marked as sent), the campaign was deleted, or the person was never a prospect. There is nowhere to store a campaign for those threads.

## 2. Goals

- Every inbox thread shows its campaign, or "No campaign".
- The inbox can be filtered by campaign, together with the existing status tabs.
- A script gives threads with no campaign a campaign chosen by the operator.

## 3. Non-goals

- Changing a thread's campaign in the UI (Q2).
- More than one campaign per thread.
- Guessing a campaign with AI or from the message text.
- Creating prospects, or changing dashboard and analytics numbers. A tag only affects the inbox.
- Raising the inbox's limit of 200 inbound and 200 outbound events (INBX-1). The filter works on the threads the inbox loads today.

## 4. Users and scenarios

- *As a user*, I want to see each thread's campaign in the list, so that I know the context before I open it.
- *As a user*, I want to filter by campaign and status together, so that I can work through, say, everyone "Interested" in one campaign.
- *As an operator*, I want to fill in the threads that have no campaign, after previewing them, so that they appear under the filter.

## 5. Requirements

Prefix: `ICT` (inbox campaign tag).

### ICT-1 — Which campaign a thread belongs to

A LinkedIn member has at most one campaign per user, shared by their thread and their accepted connection (as status is, INBX-2). The first rule that gives a campaign wins:

1. **Provider id.** A prospect of this user has the member's `linkedinProviderId`.
2. **Profile URL.** A non-demo prospect of this user with no `linkedinProviderId` has the same LinkedIn public identifier (`/in/<identifier>`, compared case-insensitively) as the sender's `profile_url`.
3. **Stored tag.** The script saved a campaign for this member (ICT-4).
4. Otherwise the thread has **no campaign**.

If several prospects match within a rule, the one whose message was sent most recently MUST win, then the most recently discovered. All prospect details on the thread (name, headline, campaign, sent time, campaign message) MUST come from that one prospect.

A real match beats a stored tag, so a campaign filled in by the script never hides the true one if a match appears later.

**Acceptance criteria**

- [x] Given a prospect in campaign A with the member's provider id, then the thread's campaign is A.
- [x] Given a prospect in campaign A with no provider id and URL `linkedin.com/in/Jane-Doe/`, when `linkedin.com/in/jane-doe` messages us, then the thread's campaign is A and its campaign message is shown.
- [x] Given two matching prospects, sent in A last week and in B yesterday, then the campaign is B.
- [x] Given a stored tag B and a prospect match A, then the campaign is A.
- [x] Given another user's prospect or tag for the same member, then it is ignored.

### ICT-2 — Campaign shown in the list

Each row in the thread list MUST show the campaign name, or a muted "No campaign". The open thread and Connected cards MUST show the same campaign as the list.

**Acceptance criteria**

- [x] Given a thread with a campaign and one without, then the rows show the name and "No campaign".

### ICT-3 — Filter by campaign

The inbox MUST have a multi-select campaign filter with "All", "No campaign" and each of the user's campaigns, including paused ones. Any mix of campaigns and "No campaign" can be ticked. "All" is the default and means every thread, with or without a campaign; ticking it clears the rest.

- The choice is in the URL as repeated `campaignId` values (`/inbox?campaignId=<id>&campaignId=none`), and combines with `status`. No `campaignId` means All.
- The menu applies on **Apply**, so a multi-campaign choice loads the inbox once.
- It applies to every tab, including Connected. The tab counts MUST cover only the selected campaigns.
- Switching tabs keeps the selection, and changing the selection keeps the tab.
- Unknown or foreign campaign ids are ignored, as an unknown `status` is today.
- With no results, the empty state says no conversations match and offers a link to clear the campaign filter.

**Acceptance criteria**

- [x] Given threads in A, B and none, when filtering by A, then only A's threads are listed and "All" counts only them.
- [x] Given A and B selected, then threads in either are listed; given B and none, then B's threads and those with no campaign.
- [x] Given nothing selected (All), then every thread is listed, with or without a campaign.
- [x] Given `campaignId=A&status=interested`, then only interested threads in A are listed.
- [x] Given `campaignId=none`, then only threads with no campaign are listed.
- [x] Given another user's campaign id, then the inbox is unfiltered and that campaign's name is not shown.

### ICT-6 — No N+1 queries

The number of database queries for the inbox list, an open thread and the script MUST NOT grow with the number of threads or campaigns. (The script reads events in batches of 500, so it adds one query per batch.) Showing the list MUST NOT cause per-thread requests or queries.

**Acceptance criteria**

- [x] Given 2 threads and then 60, across several campaigns, then `listInbox` and `fillMissingCampaigns` run the same number of SQL queries.
- [x] Given 40 threads on screen, then loading the page makes no background request per thread.

### ICT-4 — Script that fills in missing campaigns

```
npm run tag:inbox -- <user email> <campaign id> [--thread <threadId>]... [--apply]
```

- It finds the user's threads that have **no campaign** under ICT-1 and stores the given campaign for them. `--thread` (repeatable) limits it to those threads; the id is the last part of the `/inbox/:threadId` URL.
- It MUST consider all stored inbound messages for the linked account, not only the latest 200. People who only accepted a connection request are skipped.
- Without `--apply` it is a **dry run**: it prints each thread (id, name, last message date) and the total, and writes nothing.
- It MUST NOT change a thread that already has a campaign, so running it twice changes nothing the second time.
- It MUST stop with a clear error, writing nothing, if the user doesn't exist, has no linked LinkedIn account, or doesn't own the campaign, or if a `--thread` id is not one of the user's threads.
- It makes no calls to LinkedIn, Unipile or an AI provider.

**Acceptance criteria**

- [x] Given 3 threads, 1 with a campaign, when run without `--apply`, then 2 are printed and nothing is stored.
- [x] Given the same with `--apply`, then those 2 get the campaign and the third is unchanged; a second run reports 0.
- [x] Given `--thread X --apply`, then only X is tagged.
- [x] Given a campaign owned by another user, then it fails and stores nothing.
- [x] Given an untagged thread older than the latest 200 events, then it is tagged.

### ICT-5 — Deleted campaigns

Deleting a campaign MUST remove its stored tags. Its threads stay in the inbox and show "No campaign" (unless another rule in ICT-1 applies).

**Acceptance criteria**

- [x] Given a thread tagged with A by the script, when A is deleted, then the thread is still listed, with no campaign.

## 6. Invariants touched

- **INV-1 Ownership:** holds. Prospects, tags and campaigns are always looked up by the effective user, and the script checks that the user owns the campaign.
- **INV-6 No duplicates:** unchanged. The same person can still be stored twice under different URLs and providers, which is why ICT-1 has a tie-break.

## 7. Design

### Data model

Migration `0019_inbox_thread_campaign`:

```prisma
/// Campaign filled in for an inbox thread that matches no prospect (spec 009).
model InboxThreadCampaign {
  id                 String   @id @default(cuid())
  userId             String
  user               User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  /// LinkedIn provider id of the other member, as in LeadReplyStatus.
  linkedinProviderId String
  campaignId         String
  campaign           Campaign @relation(fields: [campaignId], references: [id], onDelete: Cascade)
  createdAt          DateTime @default(now())
  updatedAt          DateTime @updatedAt

  @@unique([userId, linkedinProviderId])
  @@index([campaignId])
}
```

This is separate from `LeadReplyStatus`, because a row there requires a status and clearing the status deletes the row. Campaigns found by rules 1 and 2 are worked out on read and not stored, so existing threads need no data migration and the webhook does not change.

### API

No new routes. The inbox page reads `campaignId` from its query string.

### Modules and UI

- `src/modules/inbox/service.ts`
  - `loadPeople`: apply ICT-1 and return `campaignId` with `campaignName`. Rule 2 reuses `linkedinPublicIdentifier`.
  - `listInbox`: accept a campaign filter and apply it before counting.
  - `getInboxThread`: load the campaign message from the matched prospect, not by provider id, so rule 2 matches show it.
  - `fillMissingCampaigns(userId, campaignId, { threadIds, apply })`: the script's logic, reading events in batches.
- `src/app/(main)/(app)/(active)/inbox/page.tsx` and `inbox.module.css`: campaign filter, row label, tab links that keep `campaignId`, empty state.
- `scripts/tag-inbox-campaign.ts`: argument parsing and output only, with a `tag:inbox` entry in `package.json`.

### Background jobs

None.

### External providers

None. Rule 2 needs `profile_url` in the `message.new` sender. The code already reads that field, but whether real payloads always hold a `/in/<identifier>` URL is not confirmed: check stored events before building. If it is missing, the thread falls through to rule 3.

## 8. Tasks

- [ ] Check `sender.profile_url` in real stored `message.new` events
- [x] Migration
- [x] Campaign lookup (ICT-1) and `listInbox` filter
- [x] `fillMissingCampaigns` and `scripts/tag-inbox-campaign.ts`
- [x] Inbox UI: label, select, tab links, empty state
- [x] `tests/inbox-campaigns.test.ts` (Vitest, database): ICT-1, ICT-3, ICT-4, ICT-5
- [x] Manual check in the browser: ICT-2, and keeping the filter across tabs
- [x] Update `product.md` (§4.9, §6 entities) and README (script)

## 9. Open questions

Both settled with the recommended answers on approval.

1. **How should the script choose the campaign?** Settled: the operator names it, as in ICT-4. Threads that can be matched to a prospect get their campaign automatically (ICT-1), so the ones left have no evidence pointing to a campaign. The risk is that people who were never in a campaign get filed under one, which is why the dry run and `--thread` exist.
2. **Should users be able to set or change the campaign on a thread in the UI?** Settled: not in this spec. Without it, a wrong tag from the script can only be fixed in the database.

## 10. Changelog

- 2026-12-22 — Draft created.
- 2026-12-22 — Approved with the recommended answers.
- 2026-12-22 — Implemented. Checks: `tests/inbox-campaigns.test.ts`, and the inbox page and script by hand against a local database. Not checked: whether real `message.new` payloads carry a `/in/<identifier>` `profile_url` (rule 2), which needs production data.
- 2026-12-22 — ICT-3 changed to a multi-select filter (requested in review). ICT-6 added: no N+1 queries.
- 2026-12-23 — Fixed while testing with 40 threads (the bug was already on `main`): in a production build, opening or refreshing an inbox with a few dozen rows never finished, so clicking Inbox or the All tab did nothing. The lists are now client components (`src/components/InboxLists.tsx`). Checked by hand in a browser, along with the ICT-6 check for per-thread requests.
