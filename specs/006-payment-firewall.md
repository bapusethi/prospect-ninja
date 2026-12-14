# 006 — Payment firewall (7-day free period)

- **Status:** Draft
- **Owner:**
- **Created:** 2026-12-14
- **Related:** product.md §3 (INV-1, INV-2, INV-10), §4.1 (AUTH-3, AUTH-5), §4.2 (CAMP-5, CAMP-6), §4.3 (DISC-7, DISC-9), §4.5 (AI-5), §4.6 (SEND-3, SEND-5, SEND-9), §4.7 (LINK-1–LINK-4), §7 (NFR-5); specs 001, 002, 005

## 1. Problem

Anyone can register and use Prospect Ninja for free, for as long as they like. Every active user costs us money:

- a linked LinkedIn account is billed by Unipile for as long as it stays linked;
- discovery scores candidates with paid AI calls every day (DISC-4, DISC-7);
- draft generation makes paid AI calls for every new prospect (DISC-8, AI-5).

We have no way to collect payment, no way to stop that spend for users who never intend to pay, and no way for an admin to give a prospect more time to try the product.

## 2. Goals

- Every user gets a **7-day free period** from sign-up to add payment details.
- When the free period ends without payment details, the account is **on hold**: campaigns are paused and nothing that costs us money runs (discovery, AI generation, sending).
- An account on hold for a set time has its **Unipile account unlinked**, so we stop paying for it.
- **Existing users** get a fresh 7 days starting at launch, whatever their sign-up date.
- An **admin can extend** any user's free period from `/admin`.
- Adding payment details lifts the hold **immediately**, with no data lost.

## 3. Non-goals

- Pricing, plans, tiers, coupons, invoices and tax. This spec only needs "has this user given valid payment details?" (see Q1, Q2).
- Usage-based billing or per-seat billing.
- Building our own card form. Card details never touch our servers (Stripe hosted pages only).
- Deleting user data. An account on hold keeps all its campaigns, prospects, drafts, leads and history indefinitely.
- Changing the daily caps (INV-5, INV-10).

## 4. Users and scenarios

- *As a new user*, I want to try the product for 7 days without a card, and see clearly how many days I have left.
- *As a user in my free period*, I want one button to add my payment details, so that I'm never interrupted.
- *As a user whose free period ended*, I want to still sign in, see my data and export my leads, and to get going again the moment I pay.
- *As an existing user* at launch, I want fair warning and the same 7 days as a new user, not an instant lock-out.
- *As an admin*, I want to give a promising prospect or a friendly customer extra free days from their user page in `/admin`, and see who is in a free period, paying, or on hold.
- *As the business*, I want Unipile accounts of non-paying users unlinked so that they stop costing us.

## 5. Requirements

Prefix: `PAY` (payment firewall).

### Definitions

- **Free period end** (`User.freePeriodEndsAt`): the moment the free period ends.
- **Paid**: the user has a Stripe subscription whose status is `trialing` or `active` (a payment method is on file). `past_due` counts as paid while Stripe retries the card (see PAY-9).
- **Billing state**, computed (never stored) from the above, in this order:

| State | Condition |
| --- | --- |
| `exempt` | Billing is not enforced (PAY-11), or the user is an admin (`ADMIN_EMAILS`) |
| `paid` | Paid, as defined above |
| `free` | Not paid and `now < freePeriodEndsAt` |
| `on_hold` | Not paid and `now ≥ freePeriodEndsAt` |

### PAY-1 — Free period for new users

On registration, `freePeriodEndsAt` MUST be set to registration time + **7 days** (`FREE_PERIOD_DAYS`, default 7).

**Acceptance criteria**

- [ ] Given a user who registers at 2026-12-20 10:00 UTC, then `freePeriodEndsAt` is 2026-12-27 10:00 UTC and their state is `free`.
- [ ] Given that user at 2026-12-27 10:00 UTC with no payment details, then their state is `on_hold`.

### PAY-2 — Free period for existing users

Users who exist when this feature launches MUST get a free period ending **7 days after launch**, regardless of when they signed up. This includes users who signed up less than 7 days before launch (they get the later of the two dates, which is always launch + 7 days).

Launch is the moment enforcement is turned on (PAY-11), not the moment the migration runs, so a migration deployed early does not eat into anyone's 7 days.

**Acceptance criteria**

- [ ] Given a user created in 2025, when enforcement is turned on at time T, then their `freePeriodEndsAt` is T + 7 days.
- [ ] Given a user created at T − 2 days, then their `freePeriodEndsAt` is also T + 7 days.
- [ ] Given a user who already has payment details at T, then their state is `paid` and no hold ever applies.
- [ ] Every existing user receives the launch email (PAY-8) once.

### PAY-3 — Adding payment details

A user in any state MUST be able to add payment details from **Settings → Billing** and from every billing banner. The button MUST open a Stripe Checkout session (subscription mode) for that user. Stripe stores the card; we store only Stripe IDs and the subscription status.

If the user is still in their free period, the subscription's first charge SHOULD be scheduled for `freePeriodEndsAt` (Stripe `trial_end`), so adding a card early never shortens the free period (see Q2).

Paid users MUST be able to update their card or cancel through the Stripe Customer Portal from the same page.

**Acceptance criteria**

- [ ] Given a `free` user on day 3, when they complete Checkout, then their state is `paid` and they are not charged before day 7.
- [ ] Given an `on_hold` user, when they complete Checkout, then their state is `paid` within seconds of the webhook (PAY-9), and every gated action (PAY-5) works again without any further step.
- [ ] Given a user who cancels Checkout, then nothing changes.
- [ ] No card number, CVC or expiry is ever sent to or stored by our server.

### PAY-4 — Visible countdown and warnings

Every app page MUST show a billing banner when the effective user (spec 002) is:

- `free`: *"Free period: **N days left** · Add payment details"*. From 2 days left the banner MUST use the warning colour.
- `on_hold`: *"Your free period has ended. Campaigns are paused. **Add payment details** to resume."* If the Unipile unlink (PAY-6) is scheduled, the banner MUST also say *"Your LinkedIn account will be disconnected on <date>."*

`paid` and `exempt` users see no banner. The banner MUST stack with the impersonation banner (spec 002) without hiding it.

**Acceptance criteria**

- [ ] Given a `free` user with 5 days left, then the banner shows "5 days left" in the neutral colour.
- [ ] Given a `free` user with 1 day left, then the banner is in the warning colour.
- [ ] Given an `on_hold` user, then every app page shows the hold banner with the unlink date.
- [ ] Given an admin impersonating an `on_hold` user, then both banners show.

### PAY-5 — What a hold blocks

While a user is `on_hold`, every action that costs money or reaches LinkedIn MUST be refused, from every page, route and background job:

| Action | Where | Behaviour on hold |
| --- | --- | --- |
| Scheduled discovery | Inngest fan-out and Vercel Cron (DISC-7) | Campaigns of the user are skipped, as if paused (CAMP-6) |
| Manual discovery | `POST /campaigns/:id/discover` | 402 `billing_required` |
| Draft generation | `POST /prospects/:id/generate`, `/messages/:id/generate`, `/campaigns/:id/generate-messages`, `prospect/draft.requested` job, lead outreach `generate` | 402 `billing_required`; the background job exits without an AI call |
| Targeting derivation (CAMP-4) | Campaign create / edit | Skipped; the campaign is saved without AI-derived targeting |
| Approve | `/messages/:id/approve`, `/messages/approve-all`, lead outreach `approve` | 402 `billing_required`; approval usage (INV-10) is not taken |
| Send | `/messages/:id/send`, `approve-all` | 402 `billing_required`; the message keeps its status |
| Inbox reply | `POST /inbox/:eventId/reply` | 402 `billing_required` |
| Link LinkedIn | `POST /integrations/unipile/link` | 402 `billing_required` |
| Resume a campaign | `PATCH /campaigns/:id` with `isActive: true` | Allowed (it stores the user's choice) but nothing runs until paid |

A hold MUST NOT block: signing in, viewing any page, editing or rejecting drafts, creating/editing/deleting campaigns and leads (without AI), leads export, settings, disconnecting LinkedIn, password reset, and Billing. Incoming Unipile webhooks MUST still be recorded (HOOK-1) so the inbox stays complete while the account is linked.

`402` responses MUST have the body `{ "error": "Your free period has ended. Add payment details to continue.", "code": "billing_required" }`. The UI MUST turn that code into the hold banner's call to action, not a generic error toast.

The check MUST be one shared function (`assertBillingActive(userId)`) evaluated server-side per request; the client is never trusted.

**Acceptance criteria**

- [ ] Given an `on_hold` user with 2 active campaigns, when the 08:00 UTC discovery runs, then no `DiscoveryRun` is created for them and no Unipile or AI call is made.
- [ ] Given an `on_hold` user, each route in the table returns 402 `billing_required` and writes nothing (no audit event, no approval usage).
- [ ] Given a `prospect/draft.requested` event queued before the hold, when it runs after the hold starts, then it exits with no AI call.
- [ ] Given an `on_hold` user, they can still open `/dashboard`, `/leads`, `/history`, export leads and edit a draft.
- [ ] Given an `on_hold` user who pays, then the next scheduled discovery runs their active campaigns normally.

### PAY-6 — Campaign pause keeps the user's choice

The hold MUST NOT change `Campaign.isActive`. Campaigns show as **Paused — payment required** in the UI while the user is `on_hold`, whatever their `isActive` value. When the hold is lifted, campaigns the user had active run again and campaigns the user had paused stay paused.

**Acceptance criteria**

- [ ] Given campaign A active and campaign B paused by the user, when the hold starts and then is lifted, then A is active and B is still paused.
- [ ] Given an `on_hold` user, the campaigns list shows every campaign with the "Paused — payment required" badge.

### PAY-7 — Unipile unlink after a hold

When a user has been `on_hold` for **`BILLING_UNLINK_AFTER_DAYS`** (default **7**) days, the system MUST unlink their Unipile account using the existing `disconnectUnipile` flow (deletes the account at Unipile, resets the connection to *not connected*). Set to `0` to unlink as soon as the hold starts.

- The unlink MUST happen in a background job (PAY-10), not on a user request.
- The unlink date is `freePeriodEndsAt + BILLING_UNLINK_AFTER_DAYS`; extending the free period (PAY-8) moves it.
- If the Unipile call fails with anything other than 404, the job MUST retry and MUST NOT mark the connection as unlinked.
- After unlinking, the connection's `lastError` MUST read *"Disconnected because the free period ended without payment."* so Settings explains it.
- Prospects, messages, inbox history and webhook events MUST be kept.
- After paying, the user re-links LinkedIn through the normal hosted-auth flow (LINK-1). The hold banner and the paid confirmation MUST tell them to.

**Acceptance criteria**

- [ ] Given a user `on_hold` since day 7 with a live Unipile link, when the job runs on day 14, then `DELETE /accounts/{id}` is called at Unipile and the connection is *not connected* with the explanatory `lastError`.
- [ ] Given the same user on day 13, then nothing is unlinked.
- [ ] Given Unipile returns 500, then the connection is unchanged and the job retries.
- [ ] Given a user who pays on day 10, then they are never unlinked.
- [ ] Given a user unlinked on day 14 who pays on day 20, then they can link LinkedIn again from Settings.

### PAY-8 — Admin: extend the free period

On `/admin/user/{id}`, an admin (IMP-1's `isAdminEmail` check on the real user) MUST see a **Billing** panel with:

- billing state, `freePeriodEndsAt`, days left or days on hold, unlink date, Stripe customer link, subscription status;
- **Extend** buttons: **+7 days**, **+14 days**, **+30 days**, and **Set date…** (date picker);
- an optional **Note** (≤ 500 chars) saved with the extension.

Rules:

- Extending adds days to `max(freePeriodEndsAt, now)`, so extending an `on_hold` user gives them full days from now, not from the old end.
- **Set date** MUST be in the future and at most 365 days away.
- An extension takes effect immediately: an `on_hold` user becomes `free` and every gated action works again on their next request. A user already unlinked must re-link LinkedIn themselves.
- Every extension MUST write a `BillingEvent` (`free_period_extended`) with admin user ID, old and new end, and note.
- The user SHOULD get an email: *"You have N more days of Prospect Ninja free."*
- Extending a `paid` user is allowed (it only matters if they later cancel) and the panel says so.
- Non-admins calling the admin billing API get 404, as for `/api/admin` today.

The `/admin` user list MUST show **Billing state** and **Free period ends** columns, filterable by state.

**Acceptance criteria**

- [ ] Given an `on_hold` user whose period ended 3 days ago, when an admin clicks **+7 days**, then `freePeriodEndsAt` is now + 7 days, the state is `free`, and a `BillingEvent` with the admin's ID and note exists.
- [ ] Given a `free` user with 2 days left, when an admin clicks **+14 days**, then they have 16 days left.
- [ ] Given **Set date** in the past, or more than 365 days ahead, then the API returns 400 and nothing changes.
- [ ] Given a non-admin, when they call the admin billing API, then they get 404.
- [ ] Given the admin list filtered to `on_hold`, then only users on hold are shown.

### PAY-9 — Stripe webhooks are the source of truth

`POST /api/webhooks/stripe` MUST verify the `Stripe-Signature` header with `STRIPE_WEBHOOK_SECRET` and reject unverified requests with 400. It MUST handle:

| Event | Effect |
| --- | --- |
| `checkout.session.completed` | Link Stripe customer and subscription to the user (`client_reference_id` = user ID) |
| `customer.subscription.created` / `.updated` | Store `subscriptionStatus` and `currentPeriodEnd` |
| `customer.subscription.deleted` | Store `canceled`; user falls back to `free`/`on_hold` by date |
| `invoice.payment_failed` | Email the user to update their card (Stripe handles retries) |

Processing MUST be idempotent (Stripe event ID stored; repeats are no-ops). A subscription that ends up `unpaid`, `canceled` or `incomplete_expired` counts as not paid, so a user who stops paying after their free period is put `on_hold` straight away (and unlinked per PAY-7, counted from the moment they stopped being paid; see Q4).

**Acceptance criteria**

- [ ] Given an unsigned or wrongly signed request, then 400 and nothing changes.
- [ ] Given the same event delivered twice, then it is applied once.
- [ ] Given a paying user whose subscription is deleted after their free period, then their state is `on_hold` immediately.

### PAY-10 — Billing job and emails

An Inngest cron (`billing/sweep`, hourly) MUST:

1. Send the **reminder** email to `free` users with ≤ 2 days left (once per free period).
2. Send the **hold started** email to users who became `on_hold` (once per hold).
3. Send the **unlink warning** email 2 days before the unlink date (once).
4. Unlink Unipile accounts that reached their unlink date (PAY-7), one user at a time.

Each email MUST be sent at most once per user per free period (tracked in `BillingEvent`). Emails use the SMTP setup from spec 005. The hold itself MUST NOT depend on this job: state is computed from dates on every request, so a late or failed job never gives free usage.

**Acceptance criteria**

- [ ] Given the job runs every hour for a whole free period, then the user gets exactly one reminder, one hold email and one unlink warning.
- [ ] Given the job is down for a day, then the user is still `on_hold` on time (PAY-5 holds).
- [ ] Given an admin extends a user who already got a reminder, then they get a new reminder before the new end.

### PAY-11 — Enforcement switch and demo mode

Billing is enforced only when `BILLING_ENFORCED=true` and Stripe is configured (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID`). Otherwise every user is `exempt`, no banner shows, and the app runs as today (NFR-5 still holds).

Turning enforcement on for the first time MUST run the PAY-2 backfill exactly once (stored launch timestamp in `BillingSettings.enforcedFrom`), via `npm run billing:launch`, which also queues the launch email.

**Acceptance criteria**

- [ ] Given `BILLING_ENFORCED` unset, then no user is ever blocked and `/settings` shows no Billing section.
- [ ] Given `billing:launch` run twice, then the second run changes nothing and sends no email.

## 6. Invariants touched

- **INV-1 Ownership.** Billing state and Checkout sessions are always for the effective user. Stripe webhooks match users only by `client_reference_id` / stored customer ID, never by email.
- **INV-2 Approval before send.** Unchanged; a hold adds a further check before send.
- **INV-8 Secrets stay server-side.** `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are server-only. Only the Checkout/Portal URL reaches the browser.
- **INV-10 Daily approval cap.** The billing check runs **before** approval usage is taken, so a refused approval never counts.
- **AUTH-5 / spec 002.** Impersonation stays unrestricted by admin rules, but the billing gate applies to the effective user, so an admin sees exactly what the user sees. To unblock, the admin extends the free period (PAY-8).
- **New invariant (INV-11) Pay to run.** Discovery, AI generation, approve and send run only for users in the `free`, `paid` or `exempt` state.

## 7. Design

### Data model

Migration: `20261214_payment_firewall`.

```prisma
model User {
  // …existing fields
  /// End of the free period (spec 006, PAY-1/PAY-2). Null only before billing launch.
  freePeriodEndsAt     DateTime?
  stripeCustomerId     String?   @unique
  stripeSubscriptionId String?   @unique
  /// Last Stripe subscription status: trialing | active | past_due | unpaid | canceled | incomplete | incomplete_expired
  subscriptionStatus   String?
  /// When the user last stopped being paid (for PAY-7 unlink timing after a cancellation).
  paidUntil            DateTime?
  billingEvents        BillingEvent[]
}

model BillingEvent {
  id          String   @id @default(cuid())
  userId      String
  user        User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  /// free_period_extended | reminder_sent | hold_email_sent | unlink_warning_sent |
  /// unipile_unlinked | launch_email_sent | stripe_event
  type        String
  actorUserId String?  /// Admin who extended, when type = free_period_extended
  oldEndsAt   DateTime?
  newEndsAt   DateTime?
  note        String?
  /// Stripe event ID for idempotency (PAY-9).
  externalId  String?  @unique
  data        Json?
  createdAt   DateTime @default(now())

  @@index([userId, type, createdAt])
}

model BillingSettings {
  id           Int       @id @default(1)
  /// Set once by billing:launch (PAY-2, PAY-11).
  enforcedFrom DateTime?
}
```

`freePeriodEndsAt` stays nullable so the column can ship before launch; a null value with enforcement on is treated as `enforcedFrom + 7 days` (defensive; launch fills every row).

### API

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| GET | `/api/v1/billing` | — | `{ state, freePeriodEndsAt, daysLeft, unlinkAt, subscriptionStatus }` | 401 |
| POST | `/api/v1/billing/checkout` | — | `{ url }` (Stripe Checkout) | 401, 409 if already paid |
| POST | `/api/v1/billing/portal` | — | `{ url }` (Stripe Customer Portal) | 401, 409 if no customer |
| POST | `/api/webhooks/stripe` | Stripe event | `{ received: true }` | 400 bad signature |
| GET | `/api/admin/billing/:userId` | — | billing panel data + last 20 `BillingEvent`s | 401, 404 non-admin / unknown user |
| POST | `/api/admin/billing/:userId/extend` | `{ days: 7\|14\|30 } \| { until: ISO }`, `note?` | `{ freePeriodEndsAt, state }` | 400, 401, 404 |

All gated routes in PAY-5 return 402 `billing_required`.

### Modules and UI

- `src/modules/billing/state.ts` — `getBillingState(user, now)` (pure, unit-testable), `assertBillingActive(userId)` throwing `BillingRequiredError`, mapped to 402 in `src/lib/http.ts` alongside `DailyApprovalLimitError`.
- `src/modules/billing/stripe.ts` — Checkout, Portal, webhook verification and event handling.
- `src/modules/billing/admin.ts` — extend logic (PAY-8).
- `src/modules/auth` registration — set `freePeriodEndsAt` (PAY-1).
- Gate calls added in: `modules/discovery` (manual + job), `jobs/discoverCampaigns.ts` and `inngest/functions/discover.ts` (filter out held users in the fan-out query), `inngest/functions/generateDrafts.ts`, `modules/ai`, `modules/outreach` (approve/send/approve-all), `modules/inbox` (reply), `modules/lead-outreach` (generate/approve), `modules/integrations/unipileAuth.ts` (link), `modules/campaigns` (skip CAMP-4 derivation).
- `src/components/BillingBanner.tsx` in the app layout, under `ImpersonationBanner`.
- `/settings` — new **Billing** section (state, countdown, Add payment details / Manage billing).
- Campaign list and detail — "Paused — payment required" badge.
- `/admin/user/{id}` — `BillingPanel` component beside `ImpersonateButton`; `nextAdminOptions.tsx` — list columns and state filter.

### Background jobs

- New Inngest function `billing/sweep`, cron `15 * * * *`, retries 3, concurrency 1 (PAY-10).
- Discovery fan-out query (DISC-7) gains a billing filter: `freePeriodEndsAt > now OR subscriptionStatus IN ('trialing','active','past_due')` (or enforcement off / admin).

### External providers

- **Stripe** (new): Checkout (subscription mode, `client_reference_id`, `subscription_data.trial_end` = `freePeriodEndsAt` when in the future), Customer Portal, webhooks. Test mode in dev with `stripe listen`. Network allowlist for cloud dev sessions needs `api.stripe.com`.
- **Unipile**: reuse `disconnectUnipile`; only new caller is the sweep job.
- **SMTP/Resend**: 5 new templates (launch, reminder, hold, unlink warning, extension). Watch the Resend free-tier limit (100/day) at launch: the launch email to all existing users SHOULD be batched across days if needed.
- **Demo mode**: no Stripe keys → enforcement off (PAY-11).

### Env

| Variable | Required | Default |
| --- | --- | --- |
| `BILLING_ENFORCED` | No | `false` |
| `STRIPE_SECRET_KEY` | With enforcement | — |
| `STRIPE_WEBHOOK_SECRET` | With enforcement | — |
| `STRIPE_PRICE_ID` | With enforcement | — |
| `FREE_PERIOD_DAYS` | No | `7` |
| `BILLING_UNLINK_AFTER_DAYS` | No | `7` |

## 8. Tasks

- [ ] Migration + Prisma model changes
- [ ] `billing/state.ts` with unit tests for every row of the state table
- [ ] Gate in every PAY-5 route and job; 402 mapping in `lib/http.ts`
- [ ] Stripe Checkout, Portal, webhook route
- [ ] Registration sets `freePeriodEndsAt`
- [ ] `billing:launch` script (PAY-2, PAY-11)
- [ ] `billing/sweep` Inngest function + email templates
- [ ] Billing banner, Settings → Billing, campaign badge
- [ ] Admin Billing panel, extend API, user list columns/filter
- [ ] `scripts/test-billing.ts` (`npm run test:billing`) covering PAY-1 – PAY-11 acceptance criteria, with Stripe and Unipile mocked
- [ ] README env table; `product.md` (new §4.x `PAY`, INV-11, API table) once implemented

## 9. Open questions

- **Q1. Price and plan.** One monthly plan? Price? Annual option? (Only `STRIPE_PRICE_ID` is assumed.)
- **Q2. When is the card charged?** Recommended: at the end of the free period (Stripe `trial_end`), so adding a card early is never a penalty. Alternative: charge immediately on adding a card.
- **Q3. When to unlink Unipile?** Recommended: 7 days into the hold (day 14), which gives late payers a grace window without re-doing the LinkedIn login. Unipile bills per linked account, so `0` (unlink on day 7) saves the most. Do we know Unipile's billing granularity (daily vs monthly)? If monthly, unlinking before the next billing date is what matters.
- **Q4. Paying users who stop paying.** Same hold + unlink rules as unpaid trials (as written in PAY-9), or a longer grace?
- **Q5. Permanent free accounts.** Do admins need a "never charge" flag (friends, partners), or is "Set date" up to a year enough?
- **Q6. Leads CRM features** (no AI, no LinkedIn): should they stay usable on hold (as written) to keep users engaged, or be read-only?
- **Q7. Should admins impersonating a held user be able to bypass the gate** for debugging, or is extending the period the only way (as written)?

## 10. Changelog

- 2026-12-14 — Draft created.
