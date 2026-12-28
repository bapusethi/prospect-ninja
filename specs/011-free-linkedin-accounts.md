# 011 — Free LinkedIn accounts

- **Status:** Draft
- **Owner:**
- **Created:** 2026-12-28
- **Related:** product.md §3 (INV-2, INV-3, INV-12), §4.5 (AI-9, AI-10), §4.6 (SEND-6, SEND-12), §4.7 (LINK), §4.8 (HOOK-3); spec 010 (PLN-8, Q3), specs 007 and 008

## 1. Problem

The app treats every LinkedIn account as a paid one: notes of up to 300 characters, sent with every connection request, up to 200 a week. A user without LinkedIn Premium has much lower limits:

| | Free account | Paid account (Premium, Sales Navigator, Recruiter) | App today |
| --- | --- | --- | --- |
| Length of a note | **200 characters** | 300 characters | 300 |
| Requests **with** a note | **~5 a month** | 80–100 a day, ~200 a week | 15 or 30 a day, 200 a week |
| Requests **without** a note | **~150 a week** (others say ~100) | 80–100 a day, ~200 a week | Never sent |

So for a free user, a normal draft (240–300 characters) is too long. Even with short notes, sending stops after about 5 requests, while they pay for 15 or 30 a day. The app never checks the account type; the plan form only says a paid LinkedIn account is needed (spec 010, Q3). Sources are in §7.

## 2. Goals

- The app knows whether a linked LinkedIn account is free or paid.
- Drafts for a free account fit in 200 characters, so they can be sent as they are.
- A free user can keep connecting after the month's notes are used, if they choose to.
- A free account stays inside LinkedIn's weekly and monthly limits.
- Free users know these limits before they pay us.

## 3. Non-goals

- Changing anything for paid LinkedIn accounts.
- A cheaper plan for free LinkedIn users.
- Sending the message by itself once someone accepts (Q3).
- InMail, or withdrawing old requests.
- Ramping up new LinkedIn accounts (spec 010, Q5).

## 4. Users and scenarios

- *As a free LinkedIn user*, I want drafts that fit my note limit, so I don't have to shorten each one.
- *As a free LinkedIn user*, I want to keep connecting after my 5 notes, and send my message once people accept.
- *As a free LinkedIn user*, I want to see how many notes and requests I have left.
- *As a user who buys Premium*, I want the higher limits without linking my account again.

## 5. Requirements

Prefix: `FLA` (free LinkedIn accounts).

### FLA-1 — Know the account type

Each linked account MUST have a type: `free`, `paid` or unknown (null). It is read from `is_premium` on the account owner's own profile (`GET /v2/{account_id}/users/me`).

- It is read when the account is linked or reconnected, and again before a send or a draft if the last check is over 24 hours old. Settings MUST show the type, with a **Check again** button.
- A failed check, or a reply without `is_premium`, MUST NOT block linking, drafting or sending. The last known type stays, and the next attempt is at least an hour later.
- **Unknown** accounts get 200-character drafts, which fit either type, and today's sending limits. If LinkedIn refuses, PLN-8 applies.
- A new type applies at once.

**Acceptance criteria**

- [ ] Given an account whose own profile has `is_premium: false`, when it is linked, then its type is `free` and Settings says so.
- [ ] Given the profile call fails while linking, then the account is still linked, with an unknown type.
- [ ] Given a free user who buys Premium and presses **Check again**, then the type is `paid` and the paid limits apply to the next send.
- [ ] Given an account linked before this ships, then its type is read before its next draft or send.

### FLA-2 — The limits and their configuration file

| | Config key | Free | Paid |
| --- | --- | --- | --- |
| Characters in a note | `noteMaxChars` | **200** | **300** |
| Requests with a note, in any 31 UTC days | `requestsWithNotePerMonth` | **5** | no limit |
| Requests in total, in any 7 UTC days | `requestsPerWeek` | **100** | **200** |

- These MUST live in one file, `src/config/linkedinAccounts.ts`. No other code or UI text may hard-code them. Today 300 is written in at least 8 places (§7).
- The limits that apply are the **lower** of the plan's (PLN-1) and the account's. The daily limit still comes only from the plan.
- Requests with a note count towards the weekly total too.
- The weekly limit is 100, not Unipile's ~150, because many other sources report about 100 (Q2).
- The month is any 31 days in a row, because LinkedIn doesn't say when its month restarts.

**Acceptance criteria**

- [ ] Given a free account on Growth that sent 30 requests a day for 3 days, then on day 4 it can send 10, and the 11th waits with the weekly text, showing 100.
- [ ] Given a paid account, then every limit is the same as before this spec.
- [ ] Given `free.noteMaxChars` is changed to 180 in the file, then drafting, the judge, the send check and every counter use 180.

### FLA-3 — Drafts that fit

- Drafts for a free or unknown account MUST be written for `noteMaxChars`. The limit is added to the prompt when the draft is written and MUST override the "300 characters" in the stored prompt version, so admins don't need a second prompt. The `generated` audit event records the full text used (AI-7).
- The judge (specs 007, 008) MUST take the limit as an input. Drafts over it fail gate G1. The length score C5 scales with it:

| C5 score | Limit 300 (as today) | Limit 200 |
| --- | --- | --- |
| 1 | 288–299 | 192–199 |
| 0.75 | 270–287 or 300 | 180–191 or 200 |
| 0.5 | 240–269 | 160–179 |
| 0.25 | under 240 | under 160 |

- The character counters on `/drafts`, `/send` and the message page MUST show the user's own limit.
- The admin playground SHOULD let the admin test with either limit. The default stays 300.
- Existing drafts are not rewritten. Those over 200 characters are marked as too long for a note, and the user can edit or regenerate them.
- If no draft fits, the best one is stored as today, marked as too long.

**Acceptance criteria**

- [ ] Given a free account, when a draft is generated, then the prompt asks for at most 200 characters and a 201-character candidate loses to any candidate that fits.
- [ ] Given a paid account, then the prompt and scores are the same as before this spec.
- [ ] Given a free user with an old 280-character draft, then `/drafts` shows 280/200 and marks it as too long.
- [ ] Given a free account and a 201-character approved message to someone they aren't connected to, when it would go out with a note, then nothing is sent, it stays `approved`, and the error names the 200-character limit.

### FLA-4 — When the month's notes run out

The user MUST choose what happens once a free account's notes are used:

| Choice | What happens |
| --- | --- |
| **Wait** (default) | The message waits until a note is available. It is sent automatically, as in PLN-8. |
| **Connect without a note** | The request goes out with no note. The message is kept, to send once they accept (FLA-5). |

- **Wait** is the default because a request without a note is not what the user approved. The app MUST NOT send one until the user has made this choice.
- The choice is shown when a free account is linked and when the notes first run out, and can be changed in Settings. Changing it to **Connect without a note** releases the messages waiting for a note, within the other limits.
- Notes go to the oldest approvals first.
- A note is reserved and given back under the same rules as a request (PLN-8).
- Without a note, the message length isn't checked, because the text goes out later as a direct message.
- Messages to existing connections are chats. They use no note and no request.
- Paid accounts never see this choice.

**What the user sees.** These join the texts in PLN-8, with the same **Waiting to send** label:

| Cause | Text |
| --- | --- |
| Notes used, **Wait** | "You've used your 5 connection notes for this month. Free LinkedIn accounts get about 5. This one hasn't been sent yet. Your approval is saved, and we'll send it automatically from {date}." It links to the choice above. |
| Request sent without a note | "Connection request sent without a note. Your message hasn't been sent. You can send it once {name} accepts." |

- `/send` and `/drafts` MUST show notes left this month beside the day's and week's usage. The UI SHOULD say that notes sent on LinkedIn itself aren't counted.
- The bulk-send summary MUST count requests without a note separately.

**Acceptance criteria**

- [ ] Given a free account on **Wait** that sent 5 notes this month, then the 6th message stays `approved`, shows the notes text, and goes out by itself once the oldest note is 31 days old.
- [ ] Given a free account on **Connect without a note** that sent 5 notes, then the 6th request goes out with no `message` field.
- [ ] Given a user who never made the choice, then no request without a note is ever sent.
- [ ] Given 10 sends at once with 2 notes left, then exactly 2 go out with a note.
- [ ] Given 3 messages waiting for a note, when the user picks **Connect without a note**, then they go out without one, oldest approval first.
- [ ] Given a free account with no notes left, when the user messages an existing connection, then it goes out as a chat.

### FLA-5 — After a request without a note

- The message MUST stay `approved`, never `sent` or `invitation_sent`: its text hasn't gone out. It is labelled **Waiting for them to accept**.
- When the person accepts (`relation.new`, HOOK-3), the message MUST be labelled **Connected: ready to send** and listed first on `/send`. The user sends it with one click, and it goes out as a direct message through `sendMessage`, so INV-2 is checked.
- The user can edit it while waiting. That revokes the approval as usual (INV-3), and it needs approving again. Rejecting it drops the message but doesn't withdraw the request.
- If the webhook is missed, pressing **Send** still works: the send looks up the profile and finds the connection. If the request is still pending, the existing "already pending" error is shown and nothing is sent.
- The app MUST NOT send a second request to the same person for the same message.
- The audit log records `invitation_sent` with `withNote: false`. Analytics and history count it as a connection request, not as a sent message.

**Acceptance criteria**

- [ ] Given a request sent without a note, then the message is `approved` and shown as **Waiting for them to accept**, and the hourly job doesn't send it.
- [ ] Given that person accepts, then the message shows **Connected: ready to send**, and nothing is sent until the user presses send.
- [ ] Given the user then sends it, then the approved text goes out as a chat and the status is `sent`.
- [ ] Given the message was edited meanwhile, then it can't be sent until it is approved again.
- [ ] Given the acceptance webhook never arrives, when the user presses **Send** after the person accepted, then it goes out as a chat.

### FLA-6 — When LinkedIn refuses

LinkedIn's refusal (403 `usage_limit_reached`) doesn't say whether the notes or the weekly requests ran out. A free user may also have used notes on LinkedIn itself.

- If a request **with a note** from a free account is refused, the app MUST treat the month's notes as used, and MUST NOT stop requests without a note:
  - On **Wait**, it tries one note again after 7 days, and gives up after 31 days of refusals, as in PLN-8.
  - On **Connect without a note**, the message goes back in the queue, to go out without a note at its next turn.
- If a request **without a note** is refused, PLN-8 applies unchanged: the account stops for 24 hours.
- Unipile's own 429 also follows PLN-8 unchanged.

**Acceptance criteria**

- [ ] Given a free account on **Wait** that is refused on its 3rd note, then no request with a note is tried for 7 days.
- [ ] Given a free account on **Connect without a note** that is refused on a note, then the next request goes out without one.
- [ ] Given that request is refused too, then nothing is sent from the account for 24 hours.

### FLA-7 — Tell users early

- The plan form's note ("you need a paid LinkedIn account") MUST be replaced with the real difference: *"With a free LinkedIn account, about 5 connection requests a month can include a note, of up to 200 characters. You can send more without a note, then message people once they accept."*
- `/connect-linkedin` MUST give both note lengths, and after linking MUST tell a free user their limits and ask for the choice in FLA-4.
- The numbers come from the configuration files.

**Acceptance criteria**

- [ ] Given a user choosing a plan, then the form shows the text above before they pay.
- [ ] Given a free account was just linked, then the page shows its limits and the choice.
- [ ] Given a paid account was just linked, then no warning is shown.

## 6. Invariants touched

- **INV-2 Approval before send.** Holds. A request without a note contains no text, and needs both an approved message and the user's choice (FLA-4). The text itself still goes out only as approved.
- **INV-3 Edits revoke approval.** Holds, including while waiting for acceptance.
- **INV-10 Daily approval cap.** Unchanged. Sending the message after acceptance uses no new approval, unless it was edited.
- **INV-12 Connection request cap. Changes:** the weekly limit becomes the lower of the plan's and the account's, and a free account also has a monthly limit on notes. Requests without a note count.

## 7. Design

### Data model

Migration `0023_free_linkedin_accounts`:

```prisma
model IntegrationConnection {
  // …existing fields
  /// free | paid. Null: not known yet (spec 011, FLA-1).
  accountType          String?
  /// Last attempt to read accountType, successful or not.
  accountTypeCheckedAt DateTime?
  /// wait | without_note. Null: the user hasn't chosen, treated as wait (FLA-4).
  noteFallback         String?
}

model InvitationUsage {
  // …existing fields
  /// How many of `count` had a note.
  noteCount        Int       @default(0)
  /// LinkedIn refused a note: none until this time (FLA-6).
  notesBlockedUntil DateTime?
  /// First refusal of the current run of note refusals.
  notesRefusedSince DateTime?
}

model OutreachMessage {
  // …existing fields
  /// A connection request went out without this message as its note (FLA-5).
  connectionRequestedAt DateTime?
  /// That person accepted, so the message can be sent as a chat.
  connectedAt           DateTime?
}
```

- Every request so far had a note, so the migration sets `noteCount = count`. `InvitationUsage` started with spec 010 and was seeded with 7 days, so the migration also adds days 8–31 from the `invitation_sent` audit events.
- `sendWaitReason` gains `note_limit`, which the app sends by itself later. A message waiting for acceptance is known by `connectionRequestedAt`, not by a wait reason, so the hourly job and `clearPendingSends` leave it alone.
- Unlinking clears `accountType` and `accountTypeCheckedAt`, and keeps `noteFallback`. The relinking gap in PLN-8 applies to notes too.

### API

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| POST | `/api/v1/integrations/unipile/account-type` | — | `{ accountType }` | 409 not linked; 502 Unipile failed |
| PATCH | `/api/v1/integrations/unipile` | `{ noteFallback: "wait" \| "without_note" }` | connection | 400 |
| GET | `/api/v1/limits/invitations` | — | existing + `accountType`, `notes` (limit, used, remaining, `nextNoteAt`; null when unlimited) | — |
| POST | `/api/v1/messages/approve-all` | as today | existing + `withoutNote` | as today |

### Modules and UI

- `config/linkedinAccounts.ts` (new): the limits. No server-only imports.
- `modules/integrations/accountType.ts` (new): reads, stores and refreshes the type. `unipileClient.ts`: `getOwnProfile`; `sendRelationRequest` leaves out `message` when there is no note. `unipileAuth.ts`: calls it on linking.
- `modules/limits/invitations.ts`: monthly notes in `projectSend` and `reserveInvitation`, under the same per-account lock. It loads 31 days instead of 7. `invitationText.ts`: the new texts.
- `modules/integrations/unipileProvider.ts`: with a note, without one, or wait.
- `modules/outreach/service.ts`: the outcome of a request without a note. `unipileWebhook.ts`: `relation.new` sets `connectedAt`.
- `modules/ai/facts.ts`, `judge.ts`, `demoProvider.ts`, `aiProviderImpl.ts`: the limit as an input.
- UI with a written-in 300 today: `DraftQueue`, `SendQueue`, `MessageReview`, `JudgePanel`, `PromptPlayground`, `/connect-linkedin`. Also `PlanForm`, `ConnectLinkedInPanel` and Settings.

### Background jobs

No new jobs. `outreach/resume-waiting` also resumes `note_limit` messages. `outreach/send.requested` is unchanged, apart from the new outcome.

### External providers

| Claim | Source | Confidence |
| --- | --- | --- |
| 200 characters on free, 300 on paid | [Unipile v2, Provider limits](https://developer.unipile.com/v2.0/docs/provider-limits-and-restrictions), read 2026-12-28 | High: other vendors agree |
| ~5 requests with a note a month on free | Same page. Search excerpts of [LinkedIn's help](https://www.linkedin.com/help/linkedin/answer/46662) also say five | High, though some vendors say 3, or 5 to 10 |
| ~150 requests a week without a note on free | Same Unipile page | Medium: many vendors say ~100. LinkedIn publishes no number |
| `is_premium` on the owner's profile (`users/me`) | [Unipile v2, Get a User Profile](https://developer.unipile.com/v2.0/reference/getuserprofile) | In the docs, not tried on a real account |
| 403 `usage_limit_reached` when the notes run out | Unipile documents it for relation requests in general | **Unconfirmed** for notes |

- LinkedIn's help pages couldn't be opened from the development environment, so its wording comes from search excerpts.
- The type check costs one profile request a day per account, out of about 100.
- **Demo mode:** no type, notes or limits. Drafts keep the 300 limit.

## 8. Tasks

One PR each, in this order.

0. **Check on real accounts, before building**
   - [ ] `is_premium` for one free and one paid account (Premium and, if possible, Sales Navigator)
   - [ ] The error for a note over 200 characters, and for one note more than the month allows
1. **Account type and drafts**
   - [ ] Migration, `src/config/linkedinAccounts.ts`, account type (FLA-1, FLA-2)
   - [ ] Drafts, judge and counters (FLA-3)
   - [ ] Plan form and connect page texts (FLA-7)
2. **Sending**
   - [ ] Weekly and monthly limits, the choice, and refusals (FLA-2, FLA-4, FLA-6)
   - [ ] Requests without a note and what follows (FLA-5)
3. **Verify and fold back** (with each PR)
   - [ ] `tests/free-linkedin-accounts.test.ts`; existing `sending-limits`, `connection-judge` and `best-of-three` tests still pass
   - [ ] Update `product.md` (INV-12, AI-7, AI-9, AI-10, SEND-6, SEND-12, LINK, HOOK-3), README, and spec 010 Q3

Until part 2 ships, a free account that runs out of notes is handled by PLN-8, as today.

## 9. Open questions

Open, with a proposal that stands unless changed:

- **Q2. 100 or 150 requests a week for free accounts?** Proposed: 100, the safer figure. Starter's 15 a day (105 a week) then just reaches it.
- **Q3. Should the message go out by itself once they accept?** Proposed: not in this version, the user presses send. It was already approved, so INV-2 would allow it, but it may be weeks old by then.

Resolved (2026-12-28):

- **Q1. Free users may send requests without a note** once the month's notes are used, if they choose to (FLA-4, FLA-5). **Wait** stays the default until they choose.

## 10. Changelog

- 2026-12-28 — Draft created.
- 2026-12-28 — Q1 resolved: requests without a note are allowed, by the user's choice.
