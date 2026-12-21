# 006 — Payment firewall (7-day free period)

- **Status:** Implemented
- **Owner:**
- **Created:** 2026-12-14
- **Related:** product.md §3 (INV-1, INV-2, INV-10), §4.1 (AUTH-3, AUTH-5), §4.2 (CAMP-5, CAMP-6), §4.3 (DISC-7, DISC-9), §4.5 (AI-5), §4.6 (SEND-3, SEND-5, SEND-9), §4.7 (LINK-1–LINK-4), §4.10–4.11 (LEAD, LOUT), §7 (NFR-5); specs 001, 002, 005

## 1. Problem

Anyone can register and use Prospect Ninja for free, for as long as they like. Every active user costs us money:

- a linked LinkedIn account is billed by Unipile for as long as it stays linked;
- discovery scores candidates with paid AI calls every day (DISC-4, DISC-7);
- draft generation makes paid AI calls for every new prospect (DISC-8, AI-5).

We have no way to collect payment, no way to stop that spend for users who never intend to pay, and no way for an admin to give a prospect more time to try the product, or to shut an account down.

## 2. Goals

- Every user gets a **7-day free period** from sign-up, with no card needed until it ends.
- After the free period the user pays **AUD $99 per month**, charged to a card they add any time before the period ends.
- When the free period ends without a card, the account is **on hold**: campaigns are paused, nothing that costs money runs, and the leads CRM is closed.
- A paying user whose card can't be charged for **30 days** is put on hold the same way. A paying user can cancel at any time.
- **Existing users** are not billed until an admin gives them an end date, singly or in bulk, so the switch-over is under our control.
- An **admin** can extend a user's free period (up to a year), end it (set it to a past date), or **deactivate** the user, which also unlinks their Unipile account.
- Adding a card lifts the hold **immediately**, with no data lost.

## 3. Non-goals

- Plans other than the single AUD $99/month plan; annual plans, coupons, tax handling beyond what Stripe does by default, refunds and proration.
- Usage-based or per-seat billing.
- Our own card form. Card details never touch our servers (Stripe hosted pages only).
- Automatic Unipile unlinking. Unlinking is a manual admin action (PAY-7).
- Deleting user data. An account on hold keeps all its campaigns, prospects, drafts, leads and history indefinitely.
- Changing the daily caps (INV-5, INV-10).

## 4. Users and scenarios

- *As a new user*, I want to try the product for 7 days without a card, and see clearly how many days I have left.
- *As a user in my free period*, I want to add my card whenever I like and not be charged until the free period ends.
- *As a user whose free period ended*, I want to sign in and get going again the moment I add a card.
- *As a paying user*, I want to cancel my subscription myself, and keep access until the end of the month I paid for.
- *As an existing user* at launch, I want fair warning and a free period before I have to pay, not an instant lock-out.
- *As an admin*, I want to give a prospect extra free days, end someone's free period early, or deactivate a user and unlink their LinkedIn so we stop paying Unipile for them.

## 5. Requirements

Prefix: `PAY` (payment firewall).

### Definitions

- **Free period end** (`User.freePeriodEndsAt`): the moment the free period ends.
- **Grace period**: **30 days** (`PAYMENT_GRACE_DAYS`) from the first failed charge (`User.pastDueSince`).
- **Paid**: the user's Stripe subscription status is
  - `trialing` or `active`; or
  - `past_due` and `now < pastDueSince + 30 days`.

  A subscription set to cancel at period end stays `active` until that date, so the user keeps access for the month they paid for.
- **Billing state**, computed on every request (never stored), in this order:

| State | Condition |
| --- | --- |
| `exempt` | Stripe is not configured (PAY-11), or the user is an admin (`ADMIN_EMAILS`) |
| `paid` | Paid, as defined above |
| `exempt` | Not paid and no `freePeriodEndsAt` (not billed, PAY-2) |
| `free` | Not paid and `now < freePeriodEndsAt` |
| `on_hold` | Not paid and `now ≥ freePeriodEndsAt` |

Note that a user with a card on file during the free period has status `trialing`, so they are `paid` (they have already committed).

### PAY-1 — Free period for new users

With `BILLING_ENFORCED=true`, registration MUST set `freePeriodEndsAt` to registration time + **7 days** (`FREE_PERIOD_DAYS`, default 7). With it off, new users get no end date and are treated like existing users (PAY-2). This is all `BILLING_ENFORCED` does.

**Acceptance criteria**

- [x] Given a user who registers at 2026-12-20 10:00 UTC, then `freePeriodEndsAt` is 2026-12-27 10:00 UTC and their state is `free`.
- [x] Given that user at 2026-12-27 10:00 UTC with no card, then their state is `on_hold`.

### PAY-2 — Existing users and users without an end date

A user without a `freePeriodEndsAt` MUST NOT be billed: no banner, no billing emails, never held. That covers everyone who existed before this feature, and anyone who signed up while `BILLING_ENFORCED` was off.

An admin starts billing for them by giving them an end date: on the user's Billing panel, or for many users at once with the **Set free period end…** bulk action on the `/admin` user list (PAY-8). A user's first end date MUST send them an email: *"Prospect Ninja now costs AUD $99/month. You have a free period until <date>…"* (only when the date is in the future).

**Acceptance criteria**

- [x] Given a user created in 2025 with no end date, then their state is `exempt`.
- [x] Given an admin sets an end date of T for that user and one created 2 days ago, in one bulk action, then both have `freePeriodEndsAt` = T, are `free` until T and `on_hold` after it.
- [x] Each of them gets the "moving to a paid plan" email once, and a `free_period_changed` event with the admin and note.

### PAY-3 — Adding a card and paying

A user in any state except `paid` MUST be able to add a card from the **Billing** page (`/billing`, linked from Settings and from every billing banner). The button MUST open a Stripe Checkout session (subscription mode) for the single **AUD $99/month** price (`STRIPE_PRICE_ID`).

- If the user is `free`, the subscription MUST start with a trial ending at `freePeriodEndsAt` (Stripe `trial_end`). The first AUD $99 charge happens then; adding a card early never shortens the free period.
- If the user is `on_hold`, the first charge happens immediately and the billing month starts then.
- Stripe stores the card; we store only Stripe IDs and the subscription status.

**Acceptance criteria**

- [x] Given a `free` user on day 3, when they complete Checkout, then their state is `paid` and their first charge of AUD $99 is scheduled for day 7.
- [x] Given an `on_hold` user, when they complete Checkout, then they are charged AUD $99 at once, their state is `paid` as soon as the webhook arrives (PAY-9), and every gated action (PAY-5) works again without any further step.
- [x] Given a user who abandons Checkout, then nothing changes.
- [x] No card number, CVC or expiry is ever sent to or stored by our server.

### PAY-4 — Manage and cancel

A `paid` user MUST be able to open the Stripe Customer Portal from `/billing` to update their card, see invoices, and **cancel their subscription**.

- Cancelling MUST take effect at the end of the current billing period (Portal setting: *cancel at period end*). Until then the user stays `paid`.
- Cancelling during the free period (status `trialing`) ends the subscription at `freePeriodEndsAt`; the user is never charged.
- After the subscription ends, the user is `on_hold` (their free period is over) and sees the hold screen. They can subscribe again from `/billing` at any time.

**Acceptance criteria**

- [x] Given a paid user who cancels on day 10 of a billing month, then they keep full access until day 30 of that month, then are `on_hold`.
- [x] Given a `free` user with a card on file who cancels on day 4, then they are not charged and are `on_hold` from day 7.
- [x] Given a cancelled user, when they subscribe again, then they are charged at once and are `paid`.

### PAY-5 — Banners and the hold screen

Every app page MUST show a billing banner when the effective user (spec 002) is:

- `free`: *"Free period: **N days left** · Add card"*. From 2 days left the banner MUST use the warning colour.
- `paid` with a failed payment (`past_due`): *"We couldn't charge your card. Update it by **<date>** to keep your account active."* in the warning colour, where *date* is `pastDueSince + 30 days`.

`paid` (without a failed payment) and `exempt` users see no banner.

When the effective user is `on_hold`, every app page except `/billing` and `/settings` MUST be replaced by a **hold screen**: *"Your free period has ended / Your subscription has ended. Your campaigns are paused and your data is safe. **Add card — AUD $99/month** to continue."*, with a sign-out link. The navigation stays visible, but its links lead to the hold screen.

Banners and the hold screen MUST stack with the impersonation banner (spec 002) without hiding it.

**Acceptance criteria**

- [x] Given a `free` user with 5 days left, then the banner shows "5 days left" in the neutral colour; with 1 day left, in the warning colour.
- [x] Given a `past_due` user whose first charge failed on 1 March, then the banner says to update the card by 31 March.
- [x] Given an `on_hold` user, when they open `/dashboard`, `/leads` or `/drafts`, then they see the hold screen; `/billing` and `/settings` load normally.
- [x] Given an admin impersonating an `on_hold` user, then they see the hold screen and the impersonation banner.

### PAY-6 — What a hold blocks

While the effective user is `on_hold`, everything except billing, settings and signing in MUST be refused, from every page, route and background job:

| Area | Behaviour on hold |
| --- | --- |
| Scheduled discovery (DISC-7) | The user's campaigns are skipped, as if paused (CAMP-6). No Unipile or AI call. |
| Background draft generation (`prospect/draft.requested`) | The job exits without an AI call. |
| All other `/api/v1/*` routes: campaigns, prospects, messages, inbox, integrations (link), **leads and lead outreach, including export and import**, analytics, limits | 402 `billing_required`, nothing written |
| App pages other than `/billing` and `/settings` | Hold screen (PAY-5) |

Still allowed on hold: sign in, sign out, password reset (spec 005), `/billing`, `/settings` (including disconnecting LinkedIn), `GET /api/v1/billing`, `POST /api/v1/billing/checkout`, `POST /api/v1/billing/portal`, and incoming webhooks (Unipile events are still recorded, HOOK-1, so the inbox is complete if the user comes back).

The hold MUST NOT change `Campaign.isActive`. When the hold is lifted, campaigns the user had active run again and campaigns the user had paused stay paused.

402 responses MUST have the body `{ "error": "Your free period has ended. Add a card to continue.", "code": "billing_required" }`. The UI MUST turn that code into the hold screen, not a generic error toast.

The check MUST be one shared server-side function (`assertBillingActive(user)`), applied once in the `/api/v1` route helper (`getApiUser`) and the app layout, with an explicit allow-list for the billing and settings routes. The client is never trusted.

Admins impersonating a held user get exactly the same responses (no bypass). To let a held user back in, the admin extends their free period (PAY-8).

**Acceptance criteria**

- [x] Given an `on_hold` user with 2 active campaigns, when the scheduled daily discovery runs, then no `DiscoveryRun` is created for them and no Unipile or AI call is made.
- [x] Given an `on_hold` user, `GET /api/v1/leads`, `GET /api/v1/leads/export`, `POST /api/v1/messages/:id/approve` and `POST /api/v1/campaigns/:id/discover` each return 402 `billing_required` and write nothing (no audit event, no approval usage).
- [x] Given a `prospect/draft.requested` event queued before the hold, when it runs after the hold starts, then it exits with no AI call.
- [x] Given an admin impersonating an `on_hold` user, when they call any blocked route, then they get 402 too.
- [x] Given campaign A active and B paused by the user, when the hold starts and is then lifted, then A runs and B is still paused.
- [x] Given an `on_hold` user who pays, then the next scheduled discovery runs their active campaigns normally.

### PAY-7 — Admin: deactivate user (unlink Unipile)

Unipile accounts are never unlinked automatically. On `/admin/user/{id}`, the Billing panel MUST have a **Deactivate user** button that, after a confirmation dialog:

1. sets `freePeriodEndsAt` to the current time, so the user is `on_hold` at once (if not paid);
2. unlinks their Unipile account with the existing `disconnectUnipile` flow (deletes the account at Unipile, resets the connection to *not connected*), with `lastError` set to *"Disconnected by an administrator."*;
3. writes a `BillingEvent` (`user_deactivated`) with the admin's ID and an optional note.

Rules:

- A user who is `paid` MUST NOT be deactivated: the API returns 409 `subscription_active` and the panel says *"Cancel their subscription in Stripe first."*
- If Unipile returns anything other than success or 404, the API MUST return 502, the connection MUST stay as it was, and the free period MUST NOT change (all-or-nothing from the admin's point of view).
- Prospects, messages, inbox history, leads and webhook events MUST be kept.
- A deactivated user can come back by adding a card, or by an admin extending their free period; either way they must link LinkedIn again themselves (LINK-1).
- The panel MUST also show the user's **Unipile connection status** so the admin can see who is still costing money. The admin user list MUST be filterable to "`on_hold` and LinkedIn still linked".

**Acceptance criteria**

- [x] Given an `on_hold` user with a live Unipile link, when an admin clicks **Deactivate user**, then `DELETE /accounts/{id}` is called at Unipile, the connection is *not connected* with the admin message, and a `user_deactivated` event exists.
- [x] Given a `free` user, when deactivated, then they are `on_hold` immediately and unlinked.
- [x] Given a `paid` user, then deactivate returns 409 and nothing changes.
- [x] Given Unipile returns 500, then the API returns 502 and neither the connection nor the free period changes.
- [x] Given a deactivated user who later pays, then they can link LinkedIn again from Settings.

### PAY-8 — Admin: extend or end the free period

The Billing panel on `/admin/user/{id}` (admins only, IMP-1's `isAdminEmail` check on the real user) MUST show:

- billing state, `freePeriodEndsAt`, days left or days on hold, subscription status, `pastDueSince` and grace end, a link to the Stripe customer, Unipile connection status;
- **+7 days**, **+14 days**, **+30 days** and **Set date…** buttons (these also give a first end date to a user who has none);
- an optional **Note** (≤ 500 chars) saved with the change;
- the last 20 billing events.

Rules:

- **+N days** adds to `max(freePeriodEndsAt, now)`, so extending an `on_hold` user gives them full days from now.
- **Set date** accepts any date up to **365 days** from now, including dates in the past. A past date ends the free period: the user is `on_hold` at once (if not paid). This does not unlink Unipile; use **Deactivate user** (PAY-7) for that.
- Changes take effect on the user's next request.
- Every change MUST write a `BillingEvent` (`free_period_changed`) with the admin's ID, old and new end, and note.
- When the period is extended, the user SHOULD get an email: *"You have N more days of Prospect Ninja free."* No email when it is shortened. A first end date sends the PAY-2 email instead.
- **Bulk:** the `/admin` user list MUST have a **Set free period end…** action for the selected users (up to 500): one date and an optional note, applied to each user exactly as a single **Set date** (same checks, event and email). Users that no longer exist are reported, not fatal.
- Changing the date of a `paid` user is allowed (it only matters if they later stop paying) and the panel says so.
- Non-admins calling the admin billing API get 404, as for `/api/admin` today.

The `/admin` user list MUST show **Billing state**, **Free period ends** and **LinkedIn linked** columns, filterable by state, including a **No end date (not billed)** filter.

**Acceptance criteria**

- [x] Given an `on_hold` user whose period ended 3 days ago, when an admin clicks **+7 days**, then `freePeriodEndsAt` is now + 7 days, the state is `free`, and a `free_period_changed` event with the admin's ID and note exists.
- [x] Given a `free` user with 2 days left, when an admin clicks **+14 days**, then they have 16 days left.
- [x] Given **Set date** to yesterday for a `free` user, then they are `on_hold` immediately and their Unipile link is untouched.
- [x] Given **Set date** more than 365 days ahead, then 400 and nothing changes.
- [x] Given a non-admin, when they call the admin billing API, then they get 404.

### PAY-9 — Stripe webhooks are the source of truth

`POST /api/webhooks/stripe` MUST verify the `Stripe-Signature` header with `STRIPE_WEBHOOK_SECRET` and reject unverified requests with 400. It MUST handle:

| Event | Effect |
| --- | --- |
| `checkout.session.completed` | Link Stripe customer and subscription to the user (`client_reference_id` = user ID) |
| `customer.subscription.created` / `.updated` | Store `subscriptionStatus`, `cancelAtPeriodEnd`, `currentPeriodEnd`. Entering `past_due` sets `pastDueSince` if empty; leaving it (`active`) clears it. |
| `customer.subscription.deleted` | Store `canceled`; clear `pastDueSince` |
| `invoice.payment_failed` | Email the user to update their card, with the grace end date |
| `invoice.paid` | Clear `pastDueSince` |

Processing MUST be idempotent (Stripe event ID stored; repeats are no-ops). Users are matched only by `client_reference_id` or stored `stripeCustomerId`, never by email.

Stripe's own retry settings MUST be configured to keep retrying for at least 30 days, and to **cancel the subscription** when retries run out, so Stripe stops trying once we put the user on hold. Our 30-day rule applies whatever Stripe does.

**Acceptance criteria**

- [x] Given an unsigned or wrongly signed request, then 400 and nothing changes.
- [x] Given the same event delivered twice, then it is applied once.
- [x] Given a charge that fails on day 0 and is never fixed, then the user is `paid` (with the warning banner) until day 30 and `on_hold` from day 30, even if Stripe still says `past_due`.
- [x] Given a charge that fails and then succeeds on day 12, then `pastDueSince` is cleared and the banner disappears.

### PAY-10 — Billing job and emails

An Inngest cron (`billing/sweep`, hourly) MUST send, at most once each:

1. **Reminder** to `free` users with ≤ 2 days left and no card: *"Your free period ends on <date>. Add a card to keep your campaigns running — AUD $99/month."* (once per free period; a new one after an extension).
2. **Hold started** to users who became `on_hold`.
3. **Grace ending** to `past_due` users 7 days before their 30-day grace ends.

Plus, sent from the webhook or admin action itself: **payment failed** (PAY-9), **period extended** (PAY-8) and **first end date** (PAY-2).

Each send MUST be recorded as a `BillingEvent` so the job never repeats it. Emails use the SMTP setup from spec 005. The hold itself MUST NOT depend on this job: state is computed from dates on every request, so a late or failed job never gives free usage.

**Acceptance criteria**

- [x] Given the job runs every hour for a whole free period, then the user gets exactly one reminder and one hold email.
- [x] Given the job is down for a day, then the user is still `on_hold` on time.
- [x] Given an admin extends a user who already got a reminder, then they get a new reminder before the new end.

### PAY-11 — What turns billing on and off

Whether a user is billed depends only on whether they have an end date (PAY-1, PAY-2). `BILLING_ENFORCED` only decides whether new sign-ups get one.

Billing MUST be inactive when Stripe is not configured (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID`): every user is `exempt`, no banner or hold screen shows, the sweep sends nothing, and the app runs as today (NFR-5 still holds). This is the global off switch, and it means nobody can be held without a way to pay.

**Acceptance criteria**

- [x] Given `BILLING_ENFORCED` off, then new users get no end date and are never billed.
- [x] Given `BILLING_ENFORCED` off, then users who already have an end date are still billed.
- [x] Given Stripe not configured, then every user is `exempt` and `/billing` says billing is not enabled.

## 6. Invariants touched

- **INV-1 Ownership.** Billing state and Checkout/Portal sessions are always for the effective user.
- **INV-2 Approval before send.** Unchanged; a hold blocks send before INV-2 is checked.
- **INV-8 Secrets stay server-side.** `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are server-only. Only Checkout/Portal URLs reach the browser.
- **INV-10 Daily approval cap.** The billing check runs **before** approval usage is taken, so a refused approval never counts.
- **AUTH-5 / spec 002.** Impersonation does not bypass the hold: the admin sees and gets exactly what the held user does.
- **New invariant (INV-11) Pay to use.** After the free period, the app (other than billing and settings) works only for users who are `paid` or `exempt`.

## 7. Design

### Data model

Migration: `0015_payment_firewall` (numbered like the earlier migrations).

Billing fields live in their own table, not on `User`.

```prisma
model User {
  // …existing fields
  billing       UserBilling?
  billingEvents BillingEvent[]
}

/// One row per user, created when first needed (registration with
/// BILLING_ENFORCED on, an admin change, a Stripe webhook). No row = not billed.
model UserBilling {
  userId               String    @id
  user                 User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  /// End of the free period (PAY-1, PAY-8). Null: not billed (PAY-2).
  freePeriodEndsAt     DateTime?
  stripeCustomerId     String?   @unique
  stripeSubscriptionId String?   @unique
  /// trialing | active | past_due | unpaid | canceled | incomplete | incomplete_expired
  subscriptionStatus   String?
  cancelAtPeriodEnd    Boolean   @default(false)
  currentPeriodEnd     DateTime?
  /// First failed charge not yet recovered; the 30-day grace runs from here (PAY-9).
  pastDueSince         DateTime?
  createdAt            DateTime  @default(now())
  updatedAt            DateTime  @updatedAt

  @@index([freePeriodEndsAt])
  @@index([subscriptionStatus])
}

model BillingEvent {
  id          String    @id @default(cuid())
  userId      String
  user        User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  /// free_period_changed | user_deactivated | reminder_sent | hold_email_sent |
  /// grace_ending_sent | payment_failed_sent | stripe_event
  type        String
  /// Admin who made the change (free_period_changed, user_deactivated).
  actorUserId String?
  oldEndsAt   DateTime?
  newEndsAt   DateTime?
  note        String?
  /// Stripe event ID, for idempotency (PAY-9).
  externalId  String?   @unique
  data        Json?
  createdAt   DateTime  @default(now())

  @@index([userId, type, createdAt])
}
```

A missing row or a null `freePeriodEndsAt` means the user is not billed (PAY-2).

### API

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| GET | `/api/v1/billing` | — | `{ state, freePeriodEndsAt, daysLeft, subscriptionStatus, cancelAtPeriodEnd, currentPeriodEnd, graceEndsAt, price: { amount: 9900, currency: "aud", interval: "month" } }` | 401 |
| POST | `/api/v1/billing/checkout` | — | `{ url }` | 401, 409 `already_subscribed` |
| POST | `/api/v1/billing/portal` | — | `{ url }` | 401, 409 `no_customer` |
| POST | `/api/webhooks/stripe` | Stripe event | `{ received: true }` | 400 bad signature |
| GET | `/api/admin/billing/:userId` | — | panel data + last 20 `BillingEvent`s | 401, 404 |
| POST | `/api/admin/billing/:userId/free-period` | `{ days: 7\|14\|30 } \| { until: ISO }`, `note?` | `{ freePeriodEndsAt, state }` | 400, 401, 404 |
| POST | `/api/admin/billing/:userId/deactivate` | `note?` | `{ state, connection }` | 401, 404, 409 `subscription_active`, 502 `unipile_error` |

All blocked `/api/v1` routes return 402 `billing_required` (PAY-6).

### Modules and UI

- `src/modules/billing/state.ts` — `getBillingState(user, now)` (pure, unit-tested), `assertBillingActive(user)` throwing `BillingRequiredError`, mapped to 402 in `src/lib/http.ts` alongside `DailyApprovalLimitError`.
- `src/modules/billing/stripe.ts` — Checkout, Portal, webhook verification and handlers.
- `src/modules/billing/admin.ts` — change free period (PAY-8), deactivate (PAY-7).
- `src/lib/session.ts` — `getApiUser` / app-layout user lookup apply the billing check, with an allow-list for `/api/v1/billing/*`, `/billing` and `/settings`.
- `src/modules/auth` registration — set `freePeriodEndsAt` (PAY-1).
- `src/jobs/discoverCampaigns.ts`, `src/inngest/functions/discover.ts` — filter held users out of the fan-out query; `src/inngest/functions/generateDrafts.ts` — exit on hold.
- New page `/billing`; `src/components/BillingBanner.tsx` and `HoldScreen.tsx` in the app layout, under `ImpersonationBanner`; Settings links to Billing.
- `/admin/user/{id}` — `BillingPanel` beside `ImpersonateButton`; `nextAdminOptions.tsx` — list columns and filters.

### Background jobs

- New Inngest function `billing/sweep`, cron `15 * * * *`, retries 3, concurrency 1 (PAY-10).
- Discovery fan-out (DISC-7) only includes users who are `free`, `paid` or `exempt`.

### External providers

- **Stripe** (new): one Product, one recurring Price of **AUD 99.00 / month** (`STRIPE_PRICE_ID`). Checkout in subscription mode with `client_reference_id` and, for `free` users, `subscription_data.trial_end = freePeriodEndsAt`. Customer Portal configured with *cancel at period end* and card updates. Retry settings: retry for ≥ 30 days, then cancel the subscription. Test mode in development with `stripe listen`. Cloud dev sessions need `api.stripe.com` on the network allowlist.
- **Unipile**: reuse `disconnectUnipile`; the only new caller is the admin Deactivate action.
- **SMTP/Resend**: new templates (first end date, reminder, hold, payment failed, grace ending, extended). Resend's free tier allows 100/day: the bulk action emails each user at once, so start billing existing users in batches of at most ~90 a day.
- **Demo mode**: no Stripe keys → enforcement off (PAY-11).

### Env

| Variable | Required | Default |
| --- | --- | --- |
| `BILLING_ENFORCED` | No | `false` (new sign-ups get an end date when `true`) |
| `STRIPE_SECRET_KEY` | For billing | — (without all three, everyone is exempt) |
| `STRIPE_WEBHOOK_SECRET` | For billing | — |
| `STRIPE_PRICE_ID` | For billing | — (the AUD $99/month price) |
| `FREE_PERIOD_DAYS` | No | `7` |
| `PAYMENT_GRACE_DAYS` | No | `30` |

## 8. Tasks

- [x] Migration + Prisma model changes
- [x] `billing/state.ts` with unit tests for every row of the state table and the 30-day grace
- [x] Billing gate in `getApiUser` / app layout with allow-list; 402 mapping in `lib/http.ts`; discovery and draft jobs
- [x] Checkout, Portal, webhook route
- [ ] Stripe dashboard setup (manual, see README "Billing"): Product + AUD $99/month Price, webhook endpoint, Portal *cancel at period end*, retries ≥ 30 days then cancel
- [x] Registration sets `freePeriodEndsAt` when `BILLING_ENFORCED=true`
- [x] Users without an end date are exempt; bulk **Set free period end…** action and "first end date" email (PAY-2, PAY-8)
- [x] `billing/sweep` Inngest function + email templates
- [x] `/billing` page, banner, hold screen
- [x] Admin Billing panel: change free period, Deactivate user; user list columns and filters
- [x] `scripts/test-billing.ts` (`npm run test:billing`) covering PAY-1 – PAY-11, with Stripe and Unipile mocked
- [x] README env table; `product.md` (new §4.x `PAY`, INV-11, API table) once implemented

## 9. Resolved questions

- **Q1. Price.** One plan: AUD $99 per month.
- **Q2. When is the card needed and charged?** The card can be added any time up to the end of the free period; the first charge is at the end of the free period (PAY-3).
- **Q3. Unipile unlink.** Manual only, by an admin with **Deactivate user** (PAY-7).
- **Q4. Paying users who stop paying.** Same hold after 30 days of failed charges (PAY-9). Users can cancel their subscription themselves (PAY-4).
- **Q5. Long free periods.** Up to a year via **Set date**; a past date ends the free period (PAY-8). No permanent-free flag.
- **Q6. Leads CRM on hold.** Not usable: the whole app except Billing and Settings is closed after the free period without payment (PAY-6).
- **Q7. Admin impersonating a held user.** No bypass; same hold screen and 402 responses (PAY-6).

## 10. Implementation notes

Where the code differs from, or adds to, §7:

- **Allow-list.** `getApiUser(options)` returns `{ user, response }`; every `/api/v1` handler returns `response` (401 or 402) when `user` is null. The billing check runs in `apiBillingGate` (`src/modules/billing/gate.ts`). Only the billing routes and the Settings integration routes (`GET/POST /integrations`, `GET/DELETE /integrations/unipile`) pass `allowOnHold: true`; `scripts/test-billing.ts` fails if any other route does, or if a handler skips `getApiUser()`.
- **Pages.** Next.js layouts don't know their path, so the allow-list is structural: every app page except `/billing` and `/settings` moved into the `src/app/(main)/(app)/(active)/` route group (URLs unchanged), whose layout renders the hold screen instead of the page. `requireUser()` in gated pages also redirects to `/billing` on hold, for client navigations that don't re-render the layout.
- **402 in the UI.** `BillingHoldListener` (in the app layout) watches `fetch`: a 402 `billing_required` from `/api/v1` reloads the page, which then shows the hold screen, and the caller never sees an error.
- **Checkout trial minimum.** Stripe Checkout refuses a `trial_end` under 48 hours away. With less time left, the session asks for 48 h + 1 h and the `checkout.session.completed` handler moves the subscription's `trial_end` back to `freePeriodEndsAt`.
- **Webhook ordering.** `checkout.session.completed` reads the subscription from Stripe, so the state is right even when `customer.subscription.created` arrives first (before the customer is linked). Subscription events for an older subscription are ignored unless it has ended.
- **`pastDueSince`** is also set (if empty) by `invoice.payment_failed`, the first failed charge. The payment-failed email goes once per failed-payment episode, not on every Stripe retry.
- **Email dedupe.** Email sends are claimed as a `BillingEvent` with a unique `externalId` key (`reminder:{user}:{end}`, `hold:{user}:{end}:{subscription}`, `grace_ending:{user}:{pastDueSince}`, `payment_failed:{user}:{pastDueSince}`) before sending and released if the send fails. The first-end-date and extension emails are not deduped (the `free_period_changed` event records them).
- **Bulk action** is a next-admin dialog action (`BulkFreePeriodDialog`) posting to `POST /api/admin/billing/bulk-free-period` (`{ userIds, until | days, note? }`, admins only). next-admin selects one list page at a time.
- **Deactivate** keeps a `freePeriodEndsAt` that is already in the past (instead of moving it to now), so the hold and its email don't restart.
- **Stripe client** is `fetch` against the REST API (no new npm dependency).

## 11. Changelog

- 2026-12-14 — Draft created.
- 2026-12-14 — Open questions resolved: AUD $99/month; charge at end of free period; manual Unipile unlink via Deactivate user; 30-day grace for failed payments and self-service cancel; Set date up to a year or in the past; whole app (incl. CRM) closed on hold; no impersonation bypass. Status → Approved.
- 2026-12-15 — Implemented (see §10). Acceptance criteria verified by `npm run test:billing`, plus a manual HTTP check of the hold screen, 402s and a signed webhook. Status → Implemented.
- 2026-12-15 — Launch time moved from a `BillingSettings` table to the `BILLING_ENFORCED_FROM` env var (no backfill, no `billing:launch` script); billing fields moved from `User` to a new `UserBilling` table.
- 2026-12-15 — No launch date: a user is billed only if they have an end date. `BILLING_ENFORCED` only decides whether new sign-ups get one; existing users get one from an admin (new bulk action), with a "moving to a paid plan" email. `BILLING_ENFORCED_FROM` removed; missing Stripe keys are the global off switch.
