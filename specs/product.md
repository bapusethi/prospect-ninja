# Prospect Ninja — Product Specification (baseline)

- **Status:** Implemented (describes the system as of commit `f9d40cc`, 2026-12-01)
- **Scope:** Whole product. New work gets its own spec in `specs/NNN-*.md` and is folded back here when shipped.

---

## 1. Overview

Prospect Ninja is an AI-assisted LinkedIn prospecting tool with a **human-approved send workflow**. A user describes who they want to reach (a campaign / ICP), the system discovers matching prospects each day, an AI drafts a personalised message for each one, and **nothing is sent until a person approves the exact text**. Replies and accepted connections land in an inbox for triage.

A separate, lighter **Leads CRM** lets users manage their own lead list (manual entry or CSV) and draft outreach for it, tracked manually.

### 1.1 Goals

- G1. Turn a plain-language campaign description into a steady, capped daily flow of relevant prospects.
- G2. Produce personalised first messages grounded in real profile facts, never invented ones.
- G3. Keep a human in control: every outbound message is approved by its author, and the approved text is exactly what goes out.
- G4. Work end to end without paid integrations (demo mode), and never present demo output as real.

### 1.2 Non-goals

- Scraping LinkedIn, driving a browser, or collecting LinkedIn passwords.
- Fully automatic sending without approval.
- Multi-user teams / shared workspaces (every record belongs to one user).
- Multi-step sequences and automatic follow-ups (not built yet).

### 1.3 Glossary

| Term | Meaning |
| --- | --- |
| Campaign | A targeting definition (ICP + messaging context). UI label: "Campaigns"; routes under `/targeting`. |
| ICP | Ideal customer profile: titles, industries, locations, company size, keywords, exclusions, product, objective, tone. |
| Prospect | A person found by discovery for a campaign. |
| Outreach message | One AI draft per prospect, moved through the approval/send state machine. |
| Lead | A CRM contact the user owns directly, independent of campaigns. |
| Lead outreach | An AI draft for a lead, one per lead × message type. Tracked, not sent by the app. |
| Provider | A pluggable adapter: discovery (demo, Unipile LinkedIn search; RocketReach code kept but unused), send (demo, HeyReach, Unipile), AI (demo, OpenAI, Anthropic). |
| Prospect evaluation | The AI fit score (1–100) and decision for one discovery candidate in one campaign. Every candidate is kept, added or not. |

---

## 2. Architecture

| Concern | Choice |
| --- | --- |
| App | Next.js 15 App Router, React 19, TypeScript, CSS Modules |
| Data | PostgreSQL via Prisma (`prisma/schema.prisma`) |
| Auth | Auth.js v5, email + password (bcrypt), JWT sessions |
| AI | Vercel AI SDK (OpenAI or Anthropic), legacy OpenAI SDK, or local demo templates |
| Discovery | LinkedIn Classic people search via the user's Unipile account, scored by the AI provider; or demo catalog |
| LinkedIn send / inbox | Unipile (linked account, webhooks), HeyReach (stub), or demo |
| Background jobs | Inngest (cron fan-out, discovery passes, per-prospect draft generation, background sends) |
| Hosting | Vercel + Supabase Postgres |

Code layout: business logic in `src/modules/<domain>/service.ts`; HTTP in `src/app/api/v1/**`; pages in `src/app/(main)/(app)/**` (all but `/billing` and `/settings` in the `(active)` group); jobs in `src/inngest/**` and `src/jobs/**`.

---

## 3. Invariants

These hold everywhere. Changing one requires its own approved spec.

- **INV-1 Ownership.** Every read and write is scoped to the effective user: the session user, or the user an admin is impersonating (spec 002). A user can never see or act on another user's campaigns, prospects, messages, leads, connections or inbox items. Unknown or foreign IDs return "not found".
- **INV-2 Approval before send.** A message is sent only if `status = approved`, `approvedAt` is set, and `approvedBodyHash` equals the hash of the current body.
- **INV-3 Edits revoke approval.** Any edit to a draft clears `approvedAt` and `approvedBodyHash` and returns it to review.
- **INV-4 Demo is never real.** Demo send provider results are stored as `demo_recorded`, never `sent`. Demo AI output is labelled `DEMO OUTPUT`. Demo prospects cannot be sent through a real (Unipile) account.
- **INV-5 Daily cap.** At most 15 (Starter) or 30 (Growth) new prospects per campaign per UTC day (spec 010), enforced under a per-campaign advisory lock.
- **INV-6 No duplicates.** A prospect is unique per user by LinkedIn URL and by (provider, external ID).
- **INV-7 Audit trail.** Every generate / edit / approve / reject / send attempt / outcome on a message writes an audit event with a body snapshot.
- **INV-8 Secrets stay server-side.** API keys are never sent to client components.
- **INV-9 Facts only.** AI drafts may use only facts from the prospect profile and campaign; they must not invent achievements, mutual connections or meetings.
- **INV-10 Daily approval cap.** A user can approve at most 15 (Starter) or 30 (Growth) campaign messages per UTC day (spec 010), from any page or route, counted in `ApprovalUsage` and taken atomically (spec 001).
- **INV-11 Pay to use.** With billing enforced, after the free period the app (other than billing and settings) works only for users who are `paid` or `exempt`. The check runs on the server for every `/api/v1` route (before any approval slot is taken), every app page and every background job (spec 006).
- **INV-12 Connection request cap.** The app sends at most 15 (Starter) or 30 (Growth) connection requests per linked LinkedIn account per UTC day, and at most 200 in any 7 UTC days, counted in `InvitationUsage` and taken atomically just before each request (spec 010). Chats with existing connections don't count.

---

## 4. Functional requirements

### 4.1 Authentication — `AUTH`

- **AUTH-1** Users register with name, email and password. Emails are unique. Passwords are stored as bcrypt hashes.
- **AUTH-2** Registration is rate limited to 10 per IP per hour; login to 8 attempts per email per 15 minutes.
- **AUTH-3** All app pages (`/dashboard`, `/targeting`, `/prospects`, `/drafts`, `/inbox`, `/leads`, `/outreach`, `/approval`, `/send`, `/analytics`, `/history`, `/settings`, `/billing`, `/connect-linkedin`) and `/api/v1/*` require a session. Unauthenticated page requests redirect to `/login`; API requests get 401.
- **AUTH-4** Logout clears the session. A stale session (user deleted, or `sessionVersion` changed by a password reset) is cleared and redirected to login; API requests get 401.
- **AUTH-5** An admin (`ADMIN_EMAILS`) can impersonate any non-admin user from the **Impersonate** button on `/admin/user/{id}`. While impersonating, every app page and `/api/v1` route acts as that user, with no restrictions beyond the user's own (a held user's hold applies to the admin too, PAY-6) and no logging; a purple banner with **Stop impersonating** shows on every page. It ends on Stop or logout, or if the admin loses admin rights or the user is deleted. Stored only in a signed httpOnly browser-session cookie (spec 002).
- **AUTH-6** A signed-out user can reset their password from **Forgot password?** on `/login`: a single-use link, valid 60 minutes, is emailed over SMTP (Resend). Tokens are stored only as SHA-256 hashes. The response is the same whether or not the email has an account. Requests are limited to 10 per IP per hour and 3 per account per hour (database count). A reset sets the new password (8–72 chars), revokes the user's other reset links and signs out every session by bumping `User.sessionVersion`; the user then signs in again (spec 005).

### 4.2 Campaigns — `CAMP`

- **CAMP-1** A campaign has: name (2–120 chars), description (10–1000 chars), active flag, daily discover limit, and an ICP.
- **CAMP-2** ICP fields: job titles, industries, locations, keywords, exclusions (each ≤ 40 items of ≤ 120 chars); company size (bucket `1-10 | 11-50 | 51-200 | 201-500 | 501+` or exact min/max, exact range wins); product/service (10–2000 chars); outreach objective (5–500); optional sender name; tone (`professional | friendly | conversational | direct`).
- **CAMP-3** The daily discover limit is the owner's plan limit (15 Starter, 30 Growth). A campaign can have its own lower cap (`dailyDiscoverLimit`, API only; null means none). Saving without the field keeps the cap (spec 010).
- **CAMP-7** Each campaign has a minimum AI match score from 1 to 100 (default 50). Changing the description or targeting clears the saved search cursor and marks unused qualified candidates `stale` (spec 003).
- **CAMP-4** When an AI key is configured, the system derives targeting (titles, locations, industry keywords, size range) from the description. It must only return criteria the description states or clearly implies.
- **CAMP-5** Users can list, view, edit, pause/resume and delete their campaigns. Deleting cascades to prospects, runs and messages.
- **CAMP-6** A paused campaign is skipped by scheduled discovery and rejects manual discovery with "Campaign is paused."

### 4.3 Discovery — `DISC`

- **DISC-1** Discovery uses LinkedIn Classic people search on the user's own linked Unipile account when that link is live, otherwise the demo catalog (prospects flagged `isDemo`). RocketReach is no longer selected (spec 003).
- **DISC-2** Before calling a paid provider, the system checks today's remaining quota and returns `quotaReached` without a search if it is zero.
- **DISC-3** Qualified candidates from earlier runs are used first. If they do not cover the quota, the search resumes from the campaign's saved cursor and requests 2× the shortfall (demo: 50), skipping people already stored as prospects for this user or already evaluated for this campaign.
- **DISC-4** A result matching any exclusion term is recorded as `excluded` without an AI call. The rest are scored 1–100 by the AI provider in batches (one call per 15 candidates; demo data uses local rules). Only candidates scoring at or above the campaign's `minMatchScore` (default 50) become prospects, highest score first. Every evaluation and every AI call (tokens, model, latency) is stored (spec 003).
- **DISC-5** Results are inserted in a transaction holding `pg_advisory_xact_lock(campaignId)`; the `DiscoveryRun` for (campaign, UTC date) tracks the count and status. Insertion stops at the remaining quota (INV-5). Duplicates are counted as `skippedDuplicates` (INV-6).
- **DISC-6** The response reports: added, skipped duplicates, remaining, daily limit, used today, provider, demo flag, provider-returned count, whether the provider returned nothing, and the AI scoring counts (evaluated, below threshold, excluded, backlog used, AI calls).
- **DISC-7** Scheduled discovery runs daily at 8 am Sydney time (`TZ=Australia/Sydney 0 8 * * *`, 21:00 UTC the day before in summer, 22:00 UTC in winter): Inngest fans out one `campaign/discover.requested` event per active campaign (deduped by campaign + day; retries 3; concurrency 2). `GET /api/jobs/discover` with `Bearer $CRON_SECRET` runs discovery inline on demand (no longer scheduled by Vercel Cron, so the LinkedIn account is searched once a day).
- **DISC-8** Newly added prospects trigger `prospect/draft.requested` events (deduped by prospect). If Inngest is unreachable, discovery still succeeds and drafts can be generated manually.
- **DISC-9** Users can trigger discovery manually per campaign and see the quota.
- **DISC-10** A queued discovery runs as one pass of separate Inngest steps: prepare → search → exclude → posts → one step per AI batch → add prospects. The search step saves every new person as a `DiscoveryCandidate` and moves the cursor in one transaction, so retries and later steps never pay for the search again; pending candidates from a failed pass are scored by the next pass before any new search. Candidates are kept after scoring (profile, posts, evaluation link) for later re-scoring.
- **DISC-11** A queued pass that ends short of the quota while the search has more pages queues another pass, up to 3 per chain (a manual Discover starts a new chain). `DiscoveryRun.passes` counts today's passes and `stopReason` records why the last one stopped: `quota_met`, `provider_exhausted`, `search_budget` or `pass_cap`.
- **DISC-12** LinkedIn search requests are budgeted per Unipile account per UTC day (`UNIPILE_DAILY_SEARCH_BUDGET`, default 60; LinkedIn allows about 100). Each search step reserves its pages from the budget first; when none are left the pass skips the search and the chain stops with `search_budget`. Location and industry filter ids are cached in `LinkedinSearchParameter`, so only the first lookup of a value spends a request. A 429 from Unipile reschedules the step after the reset it names. Inline discovery (cron fallback, queue unreachable) runs a single pass.

### 4.4 Prospects — `PROS`

- **PROS-1** Users can list prospects (filterable by campaign) and view a prospect's profile, match score, reasons and message status.
- **PROS-2** The LinkedIn member ID resolved through Unipile is cached on the prospect after the first lookup.

### 4.5 AI drafting — `AI`

- **AI-1** `AI_PROVIDER`: `auto`/`openai` → OpenAI via AI SDK; `anthropic` → Anthropic; `legacy` → OpenAI SDK; `demo` → local templates. With no key, demo is used.
- **AI-2** The prompt is built from a fact pack (prospect profile + campaign ICP). Placeholder product copy is ignored. Meetings are only proposed if the objective asks for one. (INV-9)
- **AI-3** Output is validated against a schema: message, personalisation reason, evidence, confidence. Stored with provider and model.
- **AI-4** Generation never overwrites a message that has been approved, rejected or processed.
- **AI-5** Bulk generation per campaign skips prospects that already have a draft and reports succeeded / failed / skipped. OpenAI calls are throttled 350 ms apart. Background generation: retries 3, concurrency 3.
- **AI-6** Drafts are labelled in the UI: Generating, Generated, Edited, Failed, or DEMO OUTPUT.
- **AI-7** The draft system prompt is stored as immutable, numbered versions (`SystemPromptVersion`), and exactly one is active (`ActiveSystemPrompt`). Every draft uses the active version, falling back to the prompt in code when there is none. The `generated` audit event records `promptVersion` and the exact `systemPrompt` text used (spec 004, PRM-7). Non-premium users (LINK-5) have their own prompt, `outreach_draft_free`, with its own versions; the audit event then also records `promptKey`. `{{NOTE_LIMIT}}` in a prompt becomes the user's note limit, and a Non-premium prompt that doesn't say 200, or still says 300, gets a block with the limit at the end (spec 011, FLA-3).
- **AI-8** Admins edit and test prompts at `/admin/prompts`: a test draft for any prospect uses cached posts only and writes nothing. Saving creates version N+1, and any version can be made active (spec 004).
- **AI-9** In the playground, a test run writes 1–5 drafts (3 by default). Connection requests are scored by an LLM judge (`src/modules/ai/judge.ts`) in one call per batch: rubric items C1–C5 add 0 to +1 each and penalties P1–P3, P5 take −1 to 0 each, times an admin-adjustable weight (default 1, so −4 to +5). Drafts over the note limit of the prospect's owner (300 characters, or 200 for a Non-premium user; an admin can switch it for a test), empty or with leftover placeholders score the minimum, and C5 scales with that limit (spec 011). Weights apply in the browser and are not stored; nothing about the playground's judging is stored (spec 007).
- **AI-10** Real prospect drafting writes `DRAFT_CANDIDATES` drafts (default 3, 1–5) in parallel with the active prompt, judges them in one call with the AI-9 judge and default weights, and stores the highest-scoring one; ties go to the higher C1, then the smaller P5 penalty, then the earlier draft. Gated or unscored drafts never beat a scored one. If the judge fails, the first ungated draft is stored, so the judge never blocks drafting. The `generated` audit event records every candidate, its score and gate, the winner and the judge's model under `judge`. `DRAFT_CANDIDATES=1` drafts once with no judge. Lead outreach is not judged (spec 008). For a Non-premium user the limit is 200 characters, and when no draft fits, one more attempt is made (spec 011, FLA-3).

### 4.6 Message review and send — `SEND`

Message states:

```
draft ──edit──▶ pending_review ──approve──▶ approved ──send──▶ sent | invitation_sent | demo_recorded
  │                   │                         │                 └──error──▶ failed (retryable)
  └──reject──▶ rejected ◀─────────reject────────┘
                  └──edit──▶ pending_review
```

- **SEND-1** One outreach message per prospect.
- **SEND-2** Edit: allowed until processed; sets `pending_review`, clears approval (INV-3), records `edited`. Takes the message out of the send queue and off the waiting list (SEND-12). Refused while the message is being sent.
- **SEND-3** Approve: forbidden from `rejected` ("Edit first") and processed states; sets `approvedAt` and `approvedBodyHash`. Limited to the plan's approvals per user per UTC day, 15 or 30 (INV-10, specs 001 and 010); at the limit the API returns 429 `daily_approval_limit` and the message is unchanged. Approving an already-approved, unchanged message is a no-op and doesn't count.
- **SEND-4** Reject: forbidden once processed.
- **SEND-5** Send: requires INV-2. The active provider is chosen as: live Unipile account → HeyReach (if configured) → demo.
- **SEND-6** Unipile send: if already connected, start/reuse a 1:1 chat. If not connected, send a connection request with the message as the note; the note must be ≤ 300 characters (200 for a Non-premium user, spec 011), otherwise fail with an instruction to shorten and re-approve. If a request is already pending, fail as retryable. Connection requests are limited (INV-12).
- **SEND-7** Outcomes: success → `sent` or `invitation_sent` with `sentAt` and provider message ID; demo → `demo_recorded` ("Not sent — demo provider"); error → `failed` with the error in the audit log. Expired Unipile sessions mark the connection as needing reconnect.
- **SEND-8** Draft queue (`/drafts`) shows `draft`, `pending_review` and `approved` messages, optionally per campaign, with a count badge in the nav.
- **SEND-9** Approve & send in bulk: all queued drafts, or only selected IDs; approved in the request, then sent by the `outreach/send.requested` job one at a time, 20–60 s apart (random), each through SEND-5; already-approved items are re-sent; returns queued / waiting / failed with per-item errors. If the queue can't be reached they stay `approved` and are reported as `notQueued`. Without a linked LinkedIn account the simulated sends are recorded in the request. Past the daily approval limit, unapproved items are left untouched and reported as `limitSkipped`; already-approved items are still retried.
- **SEND-10** Mark as sent: an approved message can be recorded as sent manually (sent outside the app), audited as `marked_sent`.
- **SEND-11** History (`/history`) lists `sent`, `invitation_sent`, `demo_recorded` and `failed` messages.
- **SEND-12** Waiting list (spec 010, PLN-8): when a connection request limit is reached, or LinkedIn (403 `usage_limit_reached`) or Unipile (429) refuses more, the message stays `approved`, shows **Waiting to send** with the reason and time, and is sent by the hourly `outreach/resume-waiting` job, oldest approval first. A refusal stops the account's requests for as long as Unipile asks, else 24 hours. After 7 days of refusals the app stops trying and asks the user to send. On hold, or when LinkedIn is disconnected, waiting messages go back to the user.

### 4.7 LinkedIn connection (Unipile) — `LINK`

- **LINK-1** Users connect their own LinkedIn account through Unipile's hosted auth link. The link carries a signed, expiring state bound to the user.
- **LINK-2** The callback attaches the Unipile `account_id` (unique across users) and marks the connection `connected`; failures store `lastError`.
- **LINK-3** Connection states shown in Settings: not connected, connected (live), needs reconnect, error. Users can disconnect.
- **LINK-4** "Live send" is true only when the connection is connected, has an account ID, and Unipile is configured.
- **LINK-5** Every user has a LinkedIn type, Premium by default. Only an admin changes it, on `/admin/user/{id}`; the app never detects it, and it survives unlinking. Limits per type are in `src/config/linkedinAccounts.ts`. Only Non-premium users see their type, in Settings, and their limits on the plan form and `/connect-linkedin` (spec 011, FLA-1, FLA-7). The free limits of about 5 notes a month and 100 requests a week are not enforced yet (spec 011, part 2).

### 4.8 Webhooks — `HOOK`

- **HOOK-1** `POST /api/webhooks/unipile` stores every request as a `WebhookEvent` (verified or not) with the raw body (≤ 64 KB), parsed payload, headers minus cookie/authorization, and best-effort user and prospect matches. Events have no foreign keys so they survive deletions.
- **HOOK-2** Verification: `unipile-signature: t=…,v0=…` is HMAC-SHA256 of `${t}.${body}` with `UNIPILE_WEBHOOK_SECRET`, timing-safe compared, rejected if older than 300 s. `UNIPILE_WEBHOOK_VERIFY=false` disables the check.
- **HOOK-3** Handled types: `message.new` (counterparty = sender when `is_sender = false`) and `relation.new` (counterparty = new connection).

### 4.9 Inbox — `INBX`

- **INBX-1** The inbox lists, for the user's linked account, one **thread** per LinkedIn member who has messaged us (built from the latest 200 inbound and 200 outbound stored webhook events), newest activity first, with name, campaign, headline, status and a preview of the latest message in either direction (ours prefixed "You:").
- **INBX-4** Each thread opens at `/inbox/:threadId`, where `threadId` is the member's LinkedIn provider id, base64url-encoded. It shows, oldest first: their messages, our messages in the same chats (matched by `chat_id`), our sent campaign message (unless it also arrived as a chat message), and when they accepted our connection request. Unknown, malformed or foreign ids return 404.
- **INBX-5** Accepted connection requests are listed in a separate **Connected** tab, with the campaign / send time when matched, status, a Message action, and a link to the conversation when that member has also messaged us. They do not appear as threads in the other tabs.
- **INBX-2** Triage status per LinkedIn member: `interested | not_now | meeting_booked` or none. It is shared by the member's thread and connection. Status tabs filter threads; counts per status (threads) and for Connected are shown.
- **INBX-6** A LinkedIn member has at most one campaign per user, shared by their thread and connection: the campaign of the prospect with their provider id, else of a non-demo prospect without a provider id that has the same profile URL identifier, else the one stored in `InboxThreadCampaign`, else "No campaign". With several matching prospects, the most recently messaged wins, then the most recently discovered (spec 009).
- **INBX-7** The campaign filter is multi-select: any mix of campaigns and "No campaign", or All (the default: every thread, with or without a campaign). It is in the URL as repeated `campaignId=<id>|none`, applies to every tab and its count, and combines with `status`. Unknown or foreign ids are ignored. Inbox query counts do not grow with the number of threads (spec 009).
- **INBX-8** `npm run tag:inbox -- <user email> <campaign id> [--thread <threadId>]... [--apply]` stores a campaign for threads that have none, across all stored messages. It is a dry run without `--apply` and never changes a thread that has a campaign. Deleting a campaign removes its stored tags (spec 009).
- **INBX-9** AI tags threads that have a campaign (INBX-6), and never reads any other: **Interested** when the prospect is interested in the campaign's product or service, and **Needs your reply** when they are waiting for our answer. It runs in the background about a minute after the prospect's latest message, and not on hold or in demo mode. The user's own status wins, clearing it turns the AI's Interested off for that member, and an AI status is marked "· AI" with a one-sentence reason on the thread. Needs your reply has its own tab (`status=needs_reply`) and goes once our reply is recorded (spec 012).
- **INBX-10** Existing conversations are tagged with `npm run classify:inbox -- <user email> [--thread <threadId>]... [--apply]` (a dry run without `--apply`) or the **Inbox tags** panel on `/admin/user/{id}`. Both cover all stored messages and skip threads that are up to date (spec 012).
- **INBX-3** Users can reply from the inbox: 1–8000 characters, sent as a 1:1 LinkedIn message via Unipile. Expired sessions prompt a reconnect.

### 4.10 Leads CRM — `LEAD`

- **LEAD-1** A lead has first/last name, job title, company, email, phone, LinkedIn URL, website, industry, location, company size, source (`manual | csv | referral | website | linkedin | other`), status (`new | contacted | interested | qualified | not_interested | converted`) and notes.
- **LEAD-2** Users can create, edit, change status, delete and bulk-delete leads, and filter/search the list. Stats by status are shown.
- **LEAD-3** CSV import parses headers, reports row-level errors, and imports valid rows. CSV export respects the current filters.

### 4.11 Lead outreach — `LOUT`

- **LOUT-1** Message types: `connection_request`, `follow_up`, `professional`. At most one active draft per lead × type; history in `LeadOutreachEvent`.
- **LOUT-2** States: `draft → approved → sent → replied`, plus `rejected`. Approved, sent and replied are locked against regeneration; existing edited or approved drafts are not overwritten.
- **LOUT-3** Edits clear approval. Approve is forbidden from `rejected`.
- **LOUT-4** "Mark as sent" requires INV-2 conditions. The app does **not** send lead outreach to LinkedIn; it is tracked only.
- **LOUT-5** "Mark as replied" is allowed from approved or sent.
- **LOUT-6** Bulk generation across selected leads, with optional campaign context.

### 4.12 Dashboard and analytics — `ANLT`

- **ANLT-1** Dashboard: KPIs (prospects, drafts, approved, sent, replies), campaign overview, and recent activity from audit events.
- **ANLT-2** Analytics: 14-day time series and per-campaign performance.

### 4.13 Billing (payment firewall) — `PAY`

Spec 006. A user is billed only if they have a free period end date (`UserBilling.freePeriodEndsAt`); without Stripe configured, every user is `exempt` (PAY-11).

- **PAY-1** With `BILLING_ENFORCED=true`, new sign-ups get an end date 7 days after registration. Otherwise they get none.
- **PAY-2** Users without an end date (existing users, or sign-ups while `BILLING_ENFORCED` was off) are exempt until an admin sets one, singly or with the **Set free period end…** bulk action. They are then emailed their date.
- **PAY-3** `/billing` opens Stripe Checkout (subscription) for the plan the user picks (spec 010). A `free` user's subscription trials until `freePeriodEndsAt`; anyone else is charged at once.
- **PAY-4** Paying users manage their card, invoices and cancellation (at period end) in the Stripe Customer Portal.
- **PAY-5** Billing state is computed per request: `exempt` (no Stripe, admin, or no end date), `paid` (`trialing`/`active`, or `past_due` for under 30 days from `pastDueSince`), `free`, `on_hold`. A banner shows the free days left (warning colour from 2 days) or a failed payment; on hold, every page except `/billing` and `/settings` is a hold screen.
- **PAY-6** On hold, every other `/api/v1` route returns 402 `billing_required` and writes nothing; scheduled discovery skips the user's campaigns and queued draft jobs exit without AI calls. `Campaign.isActive` is never changed. One check (`assertBillingActive`) in `getApiUser`, the `(active)` app layout and the jobs; admins impersonating a held user get the same.
- **PAY-7** Admins can **Deactivate user** (not while paid): on hold at once and the Unipile account unlinked; all-or-nothing if Unipile fails (502).
- **PAY-8** Admins can add 7/14/30 days (from the later of the current end and now) or set the end to any date up to 365 days ahead, with a note, for one user or many (bulk action on the user list); every change is a `BillingEvent`. The admin user list shows billing state, free period end and LinkedIn linked, with filters.
- **PAY-9** `POST /api/webhooks/stripe` (signature-verified, idempotent by event ID) is the source of truth for subscription status, `pastDueSince` and the period end. Users are matched by `client_reference_id` or the stored Stripe customer, never by email.
- **PLN** (spec 010, parts 1 and 2) Plans `starter` and `growth`, with limits in `src/config/plans.ts`. Effective plan: `UserBilling.planOverride` (admin), else `plan`, else Starter. A change starts at the next 00:00 UTC (`previousPlan`, `planChangedAt`). Admins set it from the Billing panel; each change is a `plan_changed` `BillingEvent`. The plan never grants access. Sign-ups with a free period pick the plan to try; `free` users switch it with `POST /billing/plan`. Webhooks set `plan` from the Stripe product (never `planOverride`), reading the current subscription from Stripe; an unknown product changes nothing. A payment that ends a hold starts the plan at once. Growth is offered only when `STRIPE_PRICE_ID_GROWTH` is set.
- **PAY-10** The hourly `billing/sweep` Inngest job sends the reminder (≤ 2 days left), hold-started and grace-ending emails, each at most once, recorded as `BillingEvent`s.

---

## 5. API surface (`/api/v1`, session required)

| Area | Routes |
| --- | --- |
| Campaigns | `GET/POST /campaigns`, `GET/PUT/PATCH/DELETE /campaigns/:id`, `POST /campaigns/:id/discover`, `GET /campaigns/:id/quota`, `POST /campaigns/:id/generate-messages` |
| Prospects | `GET /prospects`, `GET /prospects/:id`, `POST /prospects/:id/generate` |
| Messages | `GET /messages`, `GET/PATCH /messages/:id`, `POST /messages/:id/{generate,approve,reject,send,mark-sent}`, `POST /messages/approve-all` |
| Inbox | `POST /inbox/:eventId/reply`, `PUT /inbox/:eventId/status` |
| Integrations | `GET/POST /integrations`, `GET/DELETE /integrations/unipile`, `POST /integrations/unipile/link`, `GET /integrations/unipile/callback` |
| Leads | `GET/POST /leads`, `GET/PUT/PATCH/DELETE /leads/:id`, `POST /leads/bulk-delete`, `POST /leads/import`, `GET /leads/export`, `GET /leads/stats`, `GET/POST /leads/:id/outreach` |
| Lead outreach | `GET/POST /lead-outreach`, `GET/PATCH /lead-outreach/:id`, `POST /lead-outreach/:id/{generate,approve,reject,mark-sent,mark-replied}` |
| Analytics | `GET /analytics` |
| Limits | `GET /limits/approvals` (today's approvals: limit, used, remaining, resetsAt), `GET /limits/invitations` (connection requests today and in the last 7 days, nextSendAt) |
| Billing | `GET /billing` (state, free period, subscription, plan, plans on sale, price), `POST /billing/plan` (`{ plan }`, free period only; 409 `plan_change_not_allowed`), `POST /billing/checkout` (`{ plan }` → `{ url }`; 400 `invalid_plan`; 409 `already_subscribed`), `POST /billing/portal` (`{ url }`; 409 `no_customer`). These, Settings' integration routes and `GET/DELETE /integrations/unipile` work on hold; every other route returns 402 `billing_required` (PAY-6) |
| Admin | `POST/DELETE /api/admin/impersonation` (start / stop impersonating; admins only, else 404); `POST /api/admin/users/:userId/linkedin-type`; `GET/POST /api/admin/users/:userId/classify-inbox` (spec 012); `GET /api/admin/billing/:userId`, `POST /api/admin/billing/:userId/free-period`, `POST /api/admin/billing/:userId/plan` (`{ plan: starter \| growth \| null, note? }`), `POST /api/admin/billing/:userId/deactivate`, `POST /api/admin/billing/bulk-free-period` (spec 006) |
| Public | `POST /register`, `POST /password-reset/request` (always 202), `POST /password-reset/confirm`, `POST /api/webhooks/unipile`, `POST /api/webhooks/stripe` (Stripe signature), `GET/POST /api/jobs/discover` (cron secret), `/api/inngest` (Inngest signing key) |

Errors are JSON `{ error: string }` with an HTTP status.

---

## 6. Data model

See `prisma/schema.prisma`. Core entities: `User`, `Campaign`, `Prospect`, `DiscoveryRun`, `OutreachMessage`, `MessageAuditEvent`, `IntegrationConnection`, `WebhookEvent`, `LeadReplyStatus`, `InboxThreadCampaign` (campaign filled in for inbox threads that match no prospect, spec 009), `InboxThreadClassification` (the AI's tags for an inbox thread, spec 012), `Lead`, `LeadOutreach`, `LeadOutreachEvent`, `ApprovalUsage` (approvals per user per UTC day), `InvitationUsage` (connection requests per LinkedIn account per UTC day, and any block, spec 010), `SystemPromptVersion` and `ActiveSystemPrompt` (versioned AI prompts, spec 004), `PasswordResetToken` (hashed reset links, spec 005), `UserBilling` (free period end and Stripe subscription, one row per user) and `BillingEvent` (admin billing changes, emails sent, processed Stripe events), spec 006. `User.sessionVersion` invalidates older sessions after a password reset. All user-owned rows cascade on user delete; webhook events do not.

---

## 7. Non-functional requirements

- **NFR-1 Security.** INV-1 and INV-8; bcrypt passwords; HMAC webhook verification; signed link state; cron and Inngest endpoints authenticated by secret/signing key.
- **NFR-2 Cost control.** Paid discovery is skipped when the quota is used up (DISC-2); requests are sized to need (DISC-3).
- **NFR-3 Resilience.** Background jobs retry 3×; failure to enqueue never loses saved data (DISC-8); failed sends are retryable.
- **NFR-4 Provider politeness.** Bulk sends 20–60 s apart, at random; OpenAI bulk generation throttled 350 ms.
- **NFR-5 Configuration.** Runs with only `DATABASE_URL`, `DIRECT_URL`, `AUTH_SECRET` (all integrations fall back to demo). See README for the full env table.
- **NFR-6 Known limitation.** Rate limits are in-memory per instance, so they are not shared across serverless instances. Exception: the per-account password reset limit counts database rows (spec 005, PWR-8).

---

## 8. Verification

Existing scripts (need a database): `npm run test:foundation`, `test:campaigns`, `test:discovery`, `test:messages`, `test:leads`, `test:lead-outreach`, `test:approval-limit`, `test:impersonation`, `test:system-prompts`, `test:connection-judge` (offline; `JUDGE_LIVE=1` adds a live run), `test:password-reset`, `test:billing`, `test:rocketreach`, `test:unipile-discovery`, `test:inbox-classification` (no database; calls the real AI provider). New specs should name the script or manual check that proves each acceptance criterion.

---

## 9. Open questions / known gaps

- Q1. HeyReach provider is a stub: keep, finish, or remove?
- Q2. `/studio` (AI Message Studio) is hidden from the nav: retire or relaunch?
- Q3. Lead outreach is tracked only; should it be sendable through Unipile like campaign messages?
- Q4. Follow-up sequences after `invitation_sent` / connection accepted are not specified.
- Q5. Rate limiting should move to a shared store (NFR-6).
- Q6. Should `CAMP-4` targeting use the configured AI provider instead of OpenAI only?
