# 011 — Free LinkedIn accounts

- **Status:** Approved. Part 1 (account type and drafts) is built; part 2 (sending) is not.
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

So for a free user, a normal draft (240–300 characters) is too long. Even with short notes, sending stops after about 5 requests, while they pay for 15 or 30 a day. The app has no record of the account type; the plan form only says a paid LinkedIn account is needed (spec 010, Q3). Sources are in §7.

## 2. Goals

- An admin can mark a user as non-premium. Everyone else is treated as premium, as today.
- Drafts for a free account fit in 200 characters, so they can be sent as they are.
- A free user can keep connecting after the month's notes are used, if they choose to.
- A free account stays inside LinkedIn's weekly and monthly limits.
- Non-premium users can see their limits.
- Premium users see no change at all (FLA-8).

## 3. Non-goals

- Changing anything for paid LinkedIn accounts.
- Detecting the account type. An admin sets it (FLA-1).
- A cheaper plan for free LinkedIn users.
- Sending the message by itself once someone accepts (Q3).
- InMail, or withdrawing old requests.
- Ramping up new LinkedIn accounts (spec 010, Q5).

## 4. Users and scenarios

- *As a free LinkedIn user*, I want drafts that fit my note limit, so I don't have to shorten each one.
- *As a free LinkedIn user*, I want to keep connecting after my 5 notes, and send my message once people accept.
- *As a free LinkedIn user*, I want to see how many notes and requests I have left.
- *As a user who buys Premium*, I want an admin to switch me back, without linking my account again.
- *As an admin*, I want to mark a user as non-premium, so the app keeps to their LinkedIn limits.

## 5. Requirements

Prefix: `FLA` (free LinkedIn accounts).

### FLA-1 — An admin sets the account type

Every user has a LinkedIn account type: **Premium** (default) or **Non-premium**. In this spec, a *free account* is the linked account of a user set to Non-premium, and a *paid account* is anyone else's.

- New and existing users MUST be Premium until an admin changes it. The app MUST NOT detect or change the type itself.
- An admin sets it in the **LinkedIn type** panel on `/admin/user/{id}`; the form's own field is read-only. The `/admin/user` list MUST have a **LinkedIn type** column and filter.
- The type belongs to the user, so it stays when LinkedIn is unlinked or linked again.
- A change applies at once, to the next draft and the next send. Drafts already written are not changed (FLA-3).
- When a user goes back to Premium, messages waiting for a note are released, within the other limits. Requests already sent still count.
- Settings MUST show a Non-premium user their type, and say to contact us if they now have Premium. Users can't change it. Premium users see nothing new.
- Non-admins get 404, as for the other admin routes.

**Known gap, accepted:** a free user nobody has marked is treated as Premium, as today: drafts can be too long for LinkedIn, and sending stops after about 5 requests. The app then behaves as today (PLN-8), and the admin's panel shows the refusal, so an admin can mark them (FLA-6).

**Acceptance criteria**

- [x] Given a new user, or one from before this ships, then their type is Premium and nothing changes for them.
- [ ] Given an admin sets a user to Non-premium, then their next draft is written for 200 characters and the free limits apply to their next send.
- [ ] Given a Non-premium user who unlinks LinkedIn and links it again, then they are still Non-premium.
- [ ] Given a Non-premium user with messages waiting for a note, when an admin sets them to Premium, then those messages go out within the premium limits.
- [x] Given a non-admin, then the route returns 404 and nothing changes.

### FLA-2 — The limits and their configuration file

| | Config key | Free | Paid |
| --- | --- | --- | --- |
| Characters in a note | `noteMaxChars` | **200** | **300** |
| Requests with a note, in any 31 UTC days | `requestsWithNotePerMonth` | **5** | no limit |
| Requests in total, in any 7 UTC days | `requestsPerWeek` | **100** | no limit of its own: the plan's 200 applies |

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

The 300-character limit is in two places today: the text of the draft system prompt, and the judge's code.

**The draft prompt**

- Non-premium users have their **own** draft prompt, key `outreach_draft_free`, with its own versions and active version (spec 004). Premium users keep `outreach_draft`, unchanged.
- Migration `0024_free_draft_prompt` MUST create its version 1 from the Premium prompt in use at that moment, admins' edits included, with 300 changed to 200 and a paragraph at the end on fitting in 200 characters. If no prompt is active, the copy in code is used.
- After that the two are separate: a change to one MUST NOT change the other.
- `/admin/prompts` has a **Premium users** and a **Non-premium users** prompt. It MUST warn when the picked prospect's owner uses the other one.
- The `generated` audit event also records `promptKey` for a Non-premium user's draft.
- The placeholder `{{NOTE_LIMIT}}` MAY be used in either prompt, and becomes the sender's `noteMaxChars`.
- As a safety net, for a free account the app MUST add this block at the **end** of a prompt that doesn't say 200, or that still says 300 somewhere:

> LENGTH LIMIT FOR THIS SENDER. This replaces every other length limit or target above, including 300 characters. The message must be 200 characters or fewer, counting every letter, space, punctuation mark and line break. Aim for 180 to 199. If everything doesn't fit, keep one specific detail about the prospect, what the sender offers and one short question, and cut the rest.

- It is added when the draft is written and never stored in a version. Paid accounts never get it.
- The `generated` audit event records the full text used, block included (AI-7).
- Models count characters poorly. If none of a free account's drafts fits, the app MUST make **one** more attempt, telling the model how long the drafts were. If that fails too, the best draft is stored as today, marked as too long.

**The judge** (specs 007, 008)

- The judge's LLM never checks length: its prompt says code does. So its prompt doesn't change.
- The two length checks in code MUST take the limit as an input: gate G1 (over the limit gets the minimum score) and the length score C5, which scales with it:

| C5 score | Limit 300 (as today) | Limit 200 |
| --- | --- | --- |
| 1 | 288–299 | 192–199 |
| 0.75 | 270–287 or 300 | 180–191 or 200 |
| 0.5 | 240–269 | 160–179 |
| 0.25 | under 240 | under 160 |

**The admin playground** (`/admin/prompts`)

- When the admin picks a prospect, the playground MUST use the limit of the user who **owns** that prospect: 200 if they are Non-premium, 300 if Premium. It is read on the server, for each run.
- The prospect list and details MUST show the owner's type and limit beside their email, for example *"Non-premium · 200 characters"*.
- The admin can switch a test to the other limit, to try a prompt without changing any user. Picking another prospect goes back to its owner's limit.
- The limit applies to the drafts (same block as real drafting), the judge, **Judge again** and the character counter. The results MUST say which limit was used, and **Judge again** uses that same one.
- The editor explains the placeholder. The length block is shown read-only under the prompt when it applies. It is never saved as part of a prompt version.
- The playground doesn't make the second attempt when drafts are too long, so the admin sees what the prompt really produces.

**Everywhere else**

- The character counters on `/drafts`, `/send` and the message page MUST show the user's own limit.
- The separate cap of 300 **words** on any message (`MAX_DRAFT_WORDS`) is unrelated and stays.
- Existing drafts are not rewritten. Those over 200 characters are marked as too long for a note, and the user can edit or regenerate them.

**Acceptance criteria**

- [x] Given a free account, when a draft is generated, then the prompt has the 200-character limit (in place of the placeholder, or in the block at the end), and a 201-character candidate loses to any candidate that fits.
- [x] Given an admin makes a new Non-premium prompt version active, then free accounts get it and paid accounts' prompt is unchanged.
- [x] Given every candidate for a free account is over 200 characters, then exactly one more attempt is made.
- [x] Given a 195-character draft, then C5 is 1 for a free account and 0.25 for a paid one.
- [x] Given a paid account, then the prompt and scores are the same as before this spec.
- [x] Given a prospect owned by a Non-premium user, when the admin picks it and runs a test, then the drafts are written for 200 characters, the counter shows /200, and a 201-character draft fails the judge's length gate.
- [x] Given the admin then picks a Premium user's prospect, then the limit is 300 again.
- [x] Given the admin switches the limit for a test, then the owner's type is unchanged.
- [ ] Given the admin saves a prompt after a 200-character test, then the saved version doesn't contain the length block.
- [x] Given a free user with an old 280-character draft, then `/drafts` shows 280/200 and marks it as too long.
- [x] Given a free account and a 201-character approved message to someone they aren't connected to, when it would go out with a note, then nothing is sent, it stays `approved`, and the error names the 200-character limit.

### FLA-4 — When the month's notes run out

The user MUST choose what happens once a free account's notes are used:

| Choice | What happens |
| --- | --- |
| **Wait** (default) | The message waits until a note is available. It is sent automatically, as in PLN-8. |
| **Connect without a note** | The request goes out with no note. The message is kept, to send once they accept (FLA-5). |

- **Wait** is the default because a request without a note is not what the user approved. The app MUST NOT send one until the user has made this choice.
- The choice is in Settings for every Non-premium user, and is also offered when the notes run out, by our count or because LinkedIn refused one (FLA-6). Changing it to **Connect without a note** releases the messages waiting for a note, within the other limits.
- Notes go to the oldest approvals first.
- A note is reserved and given back under the same rules as a request (PLN-8).
- Without a note, the message length isn't checked, because the text goes out later as a direct message.
- Messages to existing connections are chats. They use no note and no request.
- Premium users never see this choice.

**What the user sees.** These join the texts in PLN-8, with the same **Waiting to send** label:

| Cause | Text |
| --- | --- |
| Notes used, **Wait** | "You've used your 5 connection notes for this month. Free LinkedIn accounts get about 5. This one hasn't been sent yet. Your approval is saved, and we'll send it automatically from {date}." It links to the choice above. |
| Request sent without a note | "Connection request sent without a note. Your message hasn't been sent. You can send it once {name} accepts." |

- For a Non-premium user, `/send` and `/drafts` MUST show notes left this month beside the day's and week's usage. The UI SHOULD say that notes sent on LinkedIn itself aren't counted.
- The bulk-send summary MUST count requests without a note separately, when there are any.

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

### FLA-6 — When LinkedIn refuses a note

The app can see that LinkedIn refused a request because of **a** limit (403 `usage_limit_reached`), but not **which** one: the error is the same for the monthly notes and the weekly requests. So when a **Non-premium** user's request **with a note** is refused this way, the app MUST assume the notes ran out, and offer to continue without them. This also covers notes used on LinkedIn itself.

For a **Premium** user the refusal is handled exactly as today (PLN-8): same text, same 24-hour retry, no offer. For them it is most likely the weekly limit.

**The offer.** `/send`, `/drafts` and the message page MUST show it to the Non-premium user until they answer:

> **LinkedIn isn't accepting more connection requests with a note from your account.** You have probably used this month's notes: free LinkedIn accounts get about 5. You can still send your connection requests, but **the notes will be dropped**. We keep your messages, so you can send them once people accept.
>
> **[Send without notes]** **[Keep waiting]**

- The refused message stays `approved` and shows **Waiting to send**. Nothing goes out without a note until the user presses **Send without notes**.
- **Send without notes** saves the choice **Connect without a note** (FLA-4) and queues the refused and waiting messages, oldest approval first, within the daily and weekly limits.
- **Keep waiting** saves **Wait**. The user can change it in Settings, and the waiting messages keep a link to the choice.
- A user who already chose **Connect without a note** isn't asked again: the refused message goes back in the queue, to go out without a note.
- After a refusal, no note is tried for 7 days. Then one is tried, and if LinkedIn accepts it, notes are used again. On **Wait**, the app gives up after 31 days of refusals, as in PLN-8.
- If the request **without** a note is refused too, the limit wasn't the notes. PLN-8 then applies unchanged: the account stops for 24 hours, with its text instead of the offer.
- Unipile's own 429 is not about notes. It follows PLN-8 and never shows the offer.
- The app MUST NOT change the user's type. The admin's LinkedIn panel MUST show when LinkedIn last refused a note, for users of either type, so an admin can spot users to mark as Non-premium.
- When an admin marks a user as Non-premium while their account is stopped after such a refusal, the 24-hour stop MUST become a notes refusal: the waiting messages wait for a note, and the user sees the offer.

**Acceptance criteria**

- [ ] Given a Non-premium user whose request with a note gets 403 `usage_limit_reached`, then the message stays `approved`, the offer is shown, and no other request goes out.
- [ ] Given a Premium user gets the same error, then they see today's text, no offer, and one request is tried again after 24 hours.
- [ ] Given an admin then marks that user as Non-premium, then the user sees the offer.
- [ ] Given that user presses **Send without notes**, then the waiting requests go out with no `message` field, oldest approval first, and their messages are kept (FLA-5).
- [ ] Given that user presses **Keep waiting**, then nothing goes out, and no note is tried for 7 days.
- [ ] Given a request without a note is refused too, then nothing is sent from the account for 24 hours and the offer is replaced by PLN-8's text.
- [ ] Given Unipile returns 429, then the offer isn't shown.
- [ ] Given a refused note, then the admin's panel shows its date and the user's type hasn't changed.

### FLA-7 — Tell non-premium users their limits

- For a Non-premium user, the plan form's note ("you need a paid LinkedIn account") MUST be replaced with: *"With a free LinkedIn account, about 5 connection requests a month can include a note, of up to 200 characters. You can send more without a note, then message people once they accept."*
- For a Non-premium user, `/connect-linkedin` MUST give the 200-character limit, their other limits and the choice in FLA-4.
- Premium users keep today's text on both pages. It already says that free accounts can send only about 5 a month.
- The numbers come from the configuration files.
- Until part 2 ships, both pages leave out sending without a note and the choice, because they don't work yet.

**Acceptance criteria**

- [ ] Given a Non-premium user, then the plan form and `/connect-linkedin` show the texts above.
- [x] Given a Premium user, then both pages are the same as before this spec.

### FLA-8 — Premium users see no change

For a user whose type is Premium, which is everyone until an admin changes it, the app MUST behave and look as it did before this spec:

| Area | For a Premium user |
| --- | --- |
| Drafting | Same prompt text, sent unchanged. Same number of drafts, no second attempt |
| Judge | Same 300 limit and scores |
| Sending | Always with a note, up to 300 characters. Same daily and weekly limits, waiting list and texts |
| LinkedIn refuses | Same as today (PLN-8) |
| Pages | No new text, counter, setting or question on any page |

Only admins see something new: the LinkedIn panel, the column and filter, and the owner's type in the playground.

**Acceptance criteria**

- [x] (Part 1) The existing tests for drafting, the judge, sending limits, messages and plans pass **without being edited**. Tests that need a change for a Premium user mean the change is wrong.
- [x] Given a Premium user, then the prompt sent to the AI is identical, character for character, to the active version.
- [ ] Given a Premium user, then no request is ever sent without a note.
- [ ] Given a user with drafts, waiting messages and usage from before the migration, then after it they have the same drafts, waiting list, limits and usage.
- [x] (Part 1) Manual: `/drafts`, `/send`, the message page, `/connect-linkedin`, `/billing` and Settings look the same before and after, for a Premium user.

## 6. Invariants touched

- **INV-2 Approval before send.** Holds. A request without a note contains no text, and needs both an approved message and the user's choice (FLA-4). The text itself still goes out only as approved.
- **INV-3 Edits revoke approval.** Holds, including while waiting for acceptance.
- **INV-10 Daily approval cap.** Unchanged. Sending the message after acceptance uses no new approval, unless it was edited.
- **INV-12 Connection request cap. Changes:** the weekly limit becomes the lower of the plan's and the account's, and a free account also has a monthly limit on notes. Requests without a note count.

## 7. Design

### Data model

Part 1's migration, `0023_linkedin_premium`, adds only `User.linkedinPremium`; `0024_free_draft_prompt` adds the Non-premium prompt. Part 2's migration adds the rest:

```prisma
model User {
  // …existing fields
  /// Has a paid LinkedIn account. Set by an admin only (spec 011, FLA-1).
  linkedinPremium Boolean @default(true)
}

model IntegrationConnection {
  // …existing fields
  /// wait | without_note. Null: the user hasn't chosen, treated as wait (FLA-4).
  noteFallback String?
  /// Last time LinkedIn refused a note, for the admin's panel (FLA-6).
  noteRefusedAt DateTime?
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
- Existing users get `linkedinPremium = true` from the column's default.
- Unlinking keeps `linkedinPremium` and `noteFallback`. The relinking gap in PLN-8 applies to notes too.

### API

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| POST | `/api/admin/users/:userId/linkedin-type` | `{ premium: boolean }` | `{ premium }` | 400, 404 |
| PATCH | `/api/v1/integrations/unipile` | `{ noteFallback: "wait" \| "without_note" }` | connection | 400 |
| GET | `/api/admin/prompts/prospects` | as today | existing + `ownerPremium`, `noteLimit` per prospect | as today |
| POST | `/api/admin/prompts/test`, `/judge` | existing + `linkedinPremium?` (default: the owner's type) | existing + `noteLimit` | as today |
| GET | `/api/v1/limits/invitations` | — | existing + `linkedinPremium`, `notes` (limit, used, remaining, `nextNoteAt`; null when unlimited) | — |
| POST | `/api/v1/messages/approve-all` | as today | existing + `withoutNote` | as today |

### Modules and UI

- `config/linkedinAccounts.ts` (new): the limits. No server-only imports.
- `modules/limits/linkedinAccount.ts` (new): `getLinkedinLimits(userId)`, used by every check, and the admin change.
- Admin: a LinkedIn panel on `/admin/user/{id}`; column and filter in `nextAdminOptions.tsx`.
- `unipileClient.ts`: `sendRelationRequest` leaves out `message` when there is no note.
- `modules/limits/invitations.ts`: monthly notes in `projectSend` and `reserveInvitation`, under the same per-account lock. It loads 31 days instead of 7. `invitationText.ts`: the new texts.
- `modules/integrations/unipileProvider.ts`: with a note, without one, or wait.
- `modules/outreach/service.ts`: the outcome of a request without a note. `unipileWebhook.ts`: `relation.new` sets `connectedAt`.
- `modules/ai/facts.ts`, `judge.ts`, `demoProvider.ts`, `aiProviderImpl.ts`: the limit as an input.
- `modules/prompts/playground.ts`: the owner's limit for tests and judging.
- UI with a written-in 300 today: `DraftQueue`, `SendQueue`, `MessageReview`, `JudgePanel`, `PromptPlayground`, `/connect-linkedin`. Also `PlanForm`, `ConnectLinkedInPanel` and Settings.

### Background jobs

No new jobs. `outreach/resume-waiting` also resumes `note_limit` messages. `outreach/send.requested` is unchanged, apart from the new outcome.

### External providers

| Claim | Source | Confidence |
| --- | --- | --- |
| 200 characters on free, 300 on paid | [Unipile v2, Provider limits](https://developer.unipile.com/v2.0/docs/provider-limits-and-restrictions), read 2026-12-28 | High: other vendors agree |
| ~5 requests with a note a month on free | Same page. Search excerpts of [LinkedIn's help](https://www.linkedin.com/help/linkedin/answer/46662) also say five | High, though some vendors say 3, or 5 to 10 |
| ~150 requests a week without a note on free | Same Unipile page | Medium: many vendors say ~100. LinkedIn publishes no number |
| 403 `usage_limit_reached` when the notes run out | Unipile documents it for relation requests in general | **Unconfirmed** for notes. If it is a different error, FLA-6 must recognise that one instead |

- LinkedIn's help pages couldn't be opened from the development environment, so its wording comes from search excerpts.
- **Demo mode:** nothing is sent, so there are no notes or limits to count. Drafts still follow the user's type.

## 8. Tasks

One PR each, in this order.

0. **Check on a real free account, before part 2**
   - [ ] The error for a note over 200 characters, and for one note more than the month allows
1. **Account type and drafts**
   - [x] Migration, `src/config/linkedinAccounts.ts`, admin setting (FLA-1, FLA-2)
   - [x] Drafts, judge and counters (FLA-3)
   - [ ] After deploying: read version 1 of the Non-premium prompt and adjust it (admin, by hand)
   - [ ] Compare drafts at 200 characters in the playground, with the live prompt, before release: do they fit, and do they still read well?
   - [x] Plan form, connect page and Settings texts (FLA-1, FLA-7)
2. **Sending**
   - [ ] Weekly and monthly limits, the choice, and refusals (FLA-2, FLA-4, FLA-6)
   - [ ] Requests without a note and what follows (FLA-5)
3. **Verify and fold back** (with each PR)
   - [ ] (Part 1 done) `tests/free-linkedin-accounts.test.ts`; existing `sending-limits`, `connection-judge` and `best-of-three` tests still pass
   - [ ] (Part 1 done) Update `product.md` (INV-12, AI-7, AI-9, AI-10, SEND-6, SEND-12, LINK, HOOK-3), README, and spec 010 Q3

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
- 2026-12-28 — FLA-1 changed: an admin sets the account type, and everyone is Premium by default. The app no longer detects it.
- 2026-12-28 — FLA-6 changed: when LinkedIn refuses a note, any user is offered to send without notes.
- 2026-12-28 — FLA-3 detailed: how the 300 in the draft prompt and in the judge is handled.
- 2026-12-28 — FLA-3: the admin playground uses the limit of the prospect's owner.
- 2026-12-28 — FLA-8 added: no change for Premium users. FLA-1, FLA-2, FLA-4, FLA-6 and FLA-7 narrowed to Non-premium users to match.
- 2026-12-28 — Approved.
- 2026-12-29 — Part 1 built (FLA-1, FLA-3, and the parts of FLA-2, FLA-7 and FLA-8 it needs). The weekly and monthly limits, the choice and refusals come with part 2.
- 2026-12-29 — FLA-3: the limit is a `{{NOTE_LIMIT}}` placeholder in the prompt. The block at the end is only for prompts that still have a fixed 300.
- 2026-12-29 — FLA-3: Non-premium users get their own prompt, copied from the one in use. Editing the live prompt by hand is no longer needed.
