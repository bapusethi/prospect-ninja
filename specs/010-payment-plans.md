# 010 — Payment plans (Starter and Growth)

- **Status:** Implemented (PLN-6 parked)
- **Owner:**
- **Created:** 2026-12-22
- **Related:** product.md §3 (INV-2, INV-5, INV-10, INV-11), §4.2 (CAMP-3), §4.3 (DISC-2, DISC-5, DISC-7), §4.6 (SEND-3, SEND-6, SEND-9), §4.13 (PAY); specs 001, 003, 006

## 1. Problem

Every user gets the same product at the same price: up to 15 new prospects per campaign per day, 15 approvals per day, AUD $99/month. A user who wants more volume can't buy it, and we can't charge more for the extra Unipile and AI spend.

Spec 006 has one Stripe price and nowhere to record what a user bought. The daily caps are constants in code (`DAILY_PROSPECT_LIMIT`, `DAILY_APPROVAL_LIMIT`).

## 2. Goals

- Two plans, **Starter** and **Growth**, with different daily limits.
- The plan is recorded in the billing table (`UserBilling`), never on `User`.
- The plan follows the **Stripe product** the user subscribed to. An admin can also set it by hand.
- A user picks the plan they want to **try free**, and is asked to pick a plan again when the free period ends.
- Growth's 30 connection requests a day stay inside what LinkedIn and Unipile tolerate over a week, not just over a day.

## 3. Non-goals

- More than two plans, annual prices, coupons, seats, add-ons or usage-based billing.
- Different features per plan. Only the limits in PLN-1 differ.
- A plan builder in the admin UI. Limits live in a configuration file (PLN-1).
- **Limiting users to 3 active campaigns** (both plans). Decided, but it ships in its own PR with its own spec. Until then, the number of active campaigns is unlimited, as today.
- Sending without approval. INV-2 stands: Growth raises how many requests may go out, not who decides.
- Connection requests without a note (see Q3).
- Changing the free period's length, the hold or the failed-payment grace (spec 006).

## 4. Users and scenarios

- *As a new user*, I want to choose which plan I try, so the trial shows me what I'd be paying for.
- *As a user whose free period ended*, I want to see both plans side by side and pick one.
- *As a Starter customer*, I want to upgrade and get the higher limits straight away.
- *As a Growth customer*, I don't want the app to get my LinkedIn account restricted.
- *As an admin*, I want to put a user on Growth without touching Stripe, and have it stick.

## 5. Requirements

Prefix: `PLN` (plans).

### PLN-1 — The plans and their configuration file

| | Config key | Starter | Growth |
| --- | --- | --- | --- |
| New prospects per **campaign** per UTC day | `prospectsPerCampaignPerDay` | **15** | **30** |
| Connection requests per **user** per UTC day | `connectionRequestsPerUserPerDay` | **15** | **30** |
| Connection requests per user in any 7 UTC days | `connectionRequestsPerUserPerWeek` | **200** | **200** |
| Price | read from Stripe | AUD $99/month | set in Stripe |

- All limits MUST live in one configuration file, `src/config/plans.ts`, and nowhere else. Changing a number there and deploying is all it takes to change a limit. No other code or UI text may hard-code 15 or 30.

```ts
export const PLANS = {
  starter: {
    name: "Starter",
    prospectsPerCampaignPerDay: 15,
    connectionRequestsPerUserPerDay: 15,
    connectionRequestsPerUserPerWeek: 200,
  },
  growth: {
    name: "Growth",
    prospectsPerCampaignPerDay: 30,
    connectionRequestsPerUserPerDay: 30, // Unipile refuses more than 50 a day by default
    connectionRequestsPerUserPerWeek: 200, // LinkedIn: ~200 a week on a paid account
  },
} as const;
```

- The daily **approval** limit (INV-10) equals `connectionRequestsPerUserPerDay`; it has no key of its own. Every connection request needs an approval (INV-2), so two separate numbers could contradict each other.
- A unit test MUST fail if a limit isn't a whole number of at least 1, if a weekly limit is below its daily one, or if a daily connection request limit is above 50.
- Unused requests are lost: nothing carries over to the next day.
- **A plan change takes effect at the next 00:00 UTC** (10 or 11 am in Sydney), when the daily counts restart. Until then the old plan's limits apply, so no day ever mixes two limits. This holds for upgrades, downgrades and admin changes. Two exceptions apply at once: a user's first plan, chosen at sign-up, and the plan a user pays for to end a hold (PLN-5). The UI MUST say when the new limits start.

**Acceptance criteria**

- [ ] Given a Growth user with 15 approvals today, when they approve a 16th message, then it succeeds; the 31st returns 429 `daily_approval_limit`.
- [ ] Given a Starter user, then the 16th approval returns 429, as today.
- [ ] Given `growth.connectionRequestsPerUserPerDay` is changed to 25 in the file, then the approval limit, the connection request limit and the plan form all show and apply 25, with no other change.
- [ ] Given a Starter user who moves to Growth today, then their limits are 15 for the rest of the UTC day and 30 from 00:00 UTC.
- [ ] Given a Growth user who moves to Starter today, then they keep 30 until 00:00 UTC, then get 15.
- [ ] Given a user who changes plan twice in one day, then the plan they had at the start of the day applies until 00:00 UTC, and the last one chosen after it.

### PLN-2 — Where the plan is stored

`UserBilling` MUST hold two nullable fields:

- **`plan`**: chosen by the user for their free period, then set from Stripe.
- **`planOverride`**: set by an admin.

The **chosen plan** is `planOverride ?? plan ?? "starter"`. The **effective plan** is the chosen plan, except on the UTC day it changed, when it is still the plan before the change (PLN-1, which also lists the exceptions). One function (`getUserPlan(userId)`) computes it, and every limit check uses it. A user with no `UserBilling` row, an exempt user, and every user when Stripe isn't configured are all Starter unless an admin overrides them.

The plan never decides access. That stays with the billing state (spec 006): an override to Growth doesn't lift a hold.

**Acceptance criteria**

- [ ] Given a user with no billing row, then their plan is Starter.
- [ ] Given `plan = starter` and `planOverride = growth`, then every limit is Growth's (from the day after it was set).
- [ ] Given an `on_hold` user with `planOverride = growth`, then they are still on hold.

### PLN-3 — The Stripe product decides the plan

Each plan has its own Stripe **product**, found from the plan's configured price (§7, *Configuration*). When a webhook links or changes a subscription, the app MUST set `plan` from the subscription item's product (`items.data[0].price.product`).

- It matches on the product, not the price, so a price change in Stripe doesn't orphan existing subscribers.
- If the app can't read the configured prices from Stripe, the webhook MUST return 500, so Stripe delivers it again.
- An unknown product MUST leave `plan` as it is and log an error. It MUST NOT fail the webhook.
- Stripe doesn't guarantee event order. For `customer.subscription.created` and `.updated`, the handler MUST read the current subscription from Stripe instead of trusting the event's copy, so a late event can't restore an old plan.
- When a subscription ends, `plan` is kept, so the plan form can preselect it (PLN-5).
- Webhooks MUST NOT write `planOverride`.

**Acceptance criteria**

- [x] Given a user who completes Checkout for the Growth product, then `plan` is `growth` once the webhook is processed.
- [x] Given a subscription changed to the Starter product in the Stripe dashboard, then `plan` becomes `starter`.
- [x] Given two `updated` events delivered in reverse order, then `plan` matches what Stripe has now.
- [x] Given an unknown product, then the webhook returns 200, `plan` is unchanged and an error is logged.
- [x] Given an admin override, when any webhook arrives, then the override is unchanged.

### PLN-4 — Choosing a plan for the free period

- When new sign-ups get a free period (`BILLING_ENFORCED=true` with Stripe configured), the sign-up form MUST ask which plan to try. Starter is preselected and no card is needed. The choice is saved as `plan`, and its limits apply at once, because there is no earlier plan.
- During the free period the user MUST be able to switch plan on `/billing`, without a card. Switching doesn't change `freePeriodEndsAt`: there is one free period, not one per plan.
- When sign-ups don't get a free period, the form doesn't ask.
- An existing user whose first end date is set by an admin (PAY-2) starts on Starter and can switch the same way.

**Acceptance criteria**

- [x] Given a sign-up that picks Growth, then `plan` is `growth`, the state is `free`, and each campaign can discover 30 prospects that day.
- [x] Given a `free` user on day 5 who switches to Growth, then the new limits start at 00:00 UTC and the end date doesn't change.
- [x] Given a `paid` or `on_hold` user, when they call the switch route, then 409 `plan_change_not_allowed` and nothing changes.
- [x] Given an invalid plan at sign-up, then 400 and no user is created.

### PLN-5 — The plan form, and paying

The hold screen (PAY-5) and `/billing` MUST show a **plan form** to any user who can subscribe: both plans side by side, with the price (read from Stripe, cached) and limits (from the configuration file), and one button each. The plan they last had is preselected and labelled *"Your trial plan"* or *"Your previous plan"*.

- Choosing a plan opens Stripe Checkout for that plan's price. `POST /api/v1/billing/checkout` takes `{ plan }`; a missing or unknown plan is 400.
- A `free` user may subscribe early to either plan. As in PAY-3, the first charge is at `freePeriodEndsAt`.
- If Stripe can't be reached for the price, the form shows the plans without prices rather than failing.
- An `on_hold` user is charged at once. There is no second free period, even on the other plan.
- When a payment ends a hold, the plan they paid for applies **at once**, not from the next 00:00 UTC: the webhook clears `previousPlan` and `planChangedAt`. Nothing could be discovered or sent during the hold. Anything used earlier the same day still counts.
- Opening Checkout MUST NOT change `plan`. Only the webhook does (PLN-3), so abandoning it changes nothing.
- An `on_hold` user with an override still picks and pays for either plan. The override only affects limits.
- The free-period banner, reminder email and hold email MUST say *"Choose a plan"* and link to `/billing`, instead of quoting a single price.

**Acceptance criteria**

- [x] Given a user whose Growth trial just ended, when they open `/dashboard`, then they see the plan form with Growth preselected.
- [x] Given that user picks Starter and pays, then they are `paid` on Starter.
- [x] Given an `on_hold` user who tried Starter and pays for Growth, then Growth limits apply as soon as the webhook arrives.
- [x] Given a `free` user on a Starter trial who subscribes to Growth, then Growth limits start at 00:00 UTC.
- [x] Given a user who abandons Checkout, then their plan and state are unchanged.
- [x] Given `POST /billing/checkout` without a plan, then 400 and no Stripe call.

### PLN-6 — Changing plan while paying (parked)

> **Parked on 2026-12-23: not agreed, not to be built yet.** The text below is the proposal so far. Until it is settled, plan switching stays **off** in the Stripe Customer Portal, and a paying user who wants another plan asks us: we change the subscription in the Stripe dashboard, and PLN-3 updates their plan.

A `paid` user changes plan in the **Stripe Customer Portal** (**Manage billing**), like cancelling today. Portal settings:

- **Upgrade:** charged at once, with the prorated difference invoiced immediately.
- **Downgrade:** at the end of the billing period ("Manage downgrades" in the portal, off by default).

The app only reacts to the webhook (PLN-3), and the new limits start at the next 00:00 UTC (PLN-1). `/billing` MUST tell the user this before they open the portal, since an upgrade is charged straight away. Stripe's docs don't say how a scheduled downgrade behaves while a subscription is `trialing`; this MUST be checked in test mode before launch, and the result written in §10.

**Acceptance criteria**

- [ ] Given a paid Starter user who upgrades, then Growth limits apply from 00:00 UTC after the webhook arrives.
- [ ] Given a paid Growth user who downgrades mid-month, then they keep Growth until the period ends, then get Starter.
- [ ] Manual: a downgrade during `trialing` was tried in Stripe test mode and the behaviour recorded.

### PLN-7 — Prospects per day: per campaign, by plan

The daily prospect limit stays **per campaign**, as today, but comes from the owner's plan: 15 on Starter, 30 on Growth.

- `Campaign.dailyDiscoverLimit` becomes an optional lower cap for one campaign. Empty means "whatever the plan allows". The campaign's limit is the smaller of the two.
- Existing values of 15 (the old maximum, which the form always saves) MUST be migrated to empty; otherwise a Growth user's old campaigns would stay at 15. The form no longer sends the field.
- The limit is checked before any paid search (DISC-2) and again when prospects are inserted, under the existing per-campaign lock.
- Deleting a prospect found today still gives its slot back.

**Acceptance criteria**

- [ ] Given a Growth user with 2 active campaigns, then each can add up to 30 prospects in a day.
- [ ] Given a Starter user with 2 active campaigns, then each can add up to 15.
- [ ] Given a campaign saved with 15 before the migration, when its owner moves to Growth, then it can find 30.
- [ ] Given a campaign with a cap of 5, then it finds at most 5 on either plan.

### PLN-8 — Connection request limits

Each user gets the daily and weekly connection request limits of their plan (PLN-1), across all their campaigns. The week is the current UTC day and the 6 before it.

A user has one linked LinkedIn account, and requests MUST be counted against that **account** (Unipile `account_id`), because that is what LinkedIn limits.

**Known gap, accepted:** disconnecting LinkedIn deletes the account at Unipile, so connecting again probably gives it a new `account_id`, and its counts start from zero. Counting per user as well would close this; we decided not to (2026-12-23).

**Why 200 a week:** LinkedIn also limits by the week, at about 200 for a paid account (see §7, *External providers*). 30 a day for 7 days is 210, so the limit only affects a user who sends 30 every day: they get 20 on the seventh. Starter can't reach it (105). Unipile's lower figure of ~150 is for free accounts sending without a note, which the app never does.

- A slot is reserved atomically just before the request is sent. It is given back only if LinkedIn or Unipile clearly refused it (a 4xx). After a timeout or 5xx it stays used, because the request may have gone out.
- Messages to people already connected are chats, not connection requests. They don't count and aren't blocked.
- At a limit, the message MUST stay `approved` and go into a **waiting list**. The app sends it **automatically** once the limit allows, oldest approval first. The user doesn't approve or press send again. It MUST NOT become `failed`, which would need a new approval and use another slot.
- If LinkedIn itself says the account's limit is reached (403 `provider/usage_limit_reached`) or Unipile returns 429, the message waits in the same way, and the app MUST stop sending connection requests from that account: until `retry-after` for Unipile's own 429, otherwise for 24 hours, then try **one** request before sending the rest.
- If LinkedIn still refuses 7 days after the first refusal, the app MUST stop trying. The messages stay `approved` on `/send`, and the user is told to check their LinkedIn account and send them from there.
- A waiting message is sent through `sendMessage`, so INV-2 is checked again. Editing or rejecting it takes it off the list. If the user goes on hold or LinkedIn is disconnected, their waiting messages leave the list and stay `approved` on `/send`, so nothing old goes out unexpectedly later.
- Waiting messages use the daily and weekly limits of the day they are sent, before newly approved ones.

**What the user sees.** A waiting message MUST be labelled **Waiting to send**, never *Sent* or just *Approved*. The text MUST say that nothing has gone out yet, that the approval is saved and that the app will send it, with the time in the user's time zone:

| Cause | Text |
| --- | --- |
| Our daily limit | "You've reached today's limit of 30 connection requests. This one hasn't been sent yet. Your approval is saved, and we'll send it automatically after {time}." |
| Our weekly limit | "You've reached this week's limit of 200 connection requests. This one hasn't been sent yet. Your approval is saved, and we'll send it automatically from {date}." |
| LinkedIn or Unipile refused | "LinkedIn isn't accepting more connection requests from your account right now. This one hasn't been sent yet. Your approval is saved, and we'll try again from {time}." |
| Still refused after 7 days | "LinkedIn still isn't accepting connection requests from your account, so we've stopped trying. Check your LinkedIn account, then send this from the Send page." |

- The numbers come from the configuration file. The times are "from" or "after", because older waiting messages go first.
- LinkedIn doesn't say whether a refusal is for the day, week or month, or when it ends, so the third text MUST NOT promise a date it will be sent.
- After a bulk send, the summary MUST give both counts, for example *"22 sending, 8 waiting for your LinkedIn limit"*.
- `/send` and `/drafts` MUST show the day's and week's usage.
- Requests sent outside the app aren't visible to us and don't count. The UI SHOULD say so.

**Acceptance criteria**

- [x] Given a Growth account that sent 30 requests today, then the 31st isn't sent, its message is `approved` and shown as **Waiting to send** with the daily text, and it goes out by itself after 00:00 UTC.
- [x] Given a Growth account that sent 30 a day for 6 days, then on day 7 it can send 20, and the 21st waits, with the weekly text and date.
- [x] Given an account at its limit, when the user sends to someone they are connected to, then it goes out as a chat.
- [x] Given 20 sends at once with 5 slots left, then exactly 5 requests go out.
- [x] Given Unipile returns 403 `usage_limit_reached`, then the message is shown as **Waiting to send** with the LinkedIn text, and no other connection request from that account is attempted for 24 hours.
- [x] Given those 24 hours have passed and LinkedIn accepts the next request, then the waiting messages are sent in order of approval, with no action by the user.
- [x] Given LinkedIn still refuses after 7 days, then the app stops trying and the user sees the last text.
- [x] Given a waiting message that is edited or rejected, then it isn't sent.
- [x] Given a user with waiting messages who goes on hold and later pays, then those messages are on `/send` and weren't sent by themselves.
- [x] Given a request that times out, then its slot stays used.

### PLN-9 — Bulk sends run in the background

**Approve & send** for many drafts MUST approve them in the request, then queue the sends as a background job. Unipile allows **one connection request every 10 seconds**, so 30 take at least 5 minutes. Today they are sent 1.5 s apart inside one web request, which would hit that limit and time out.

- Sends for one LinkedIn account run one at a time, with a random gap of 20–60 seconds before each connection request. Unipile asks for irregular spacing.
- Each send goes through the existing `sendMessage`, so INV-2 is checked again at that moment. A message edited or rejected while queued isn't sent. A user who goes on hold while messages are queued sends nothing (PAY-6).
- A retried job MUST NOT send a message twice.
- The response reports how many were queued and how many were skipped at the approval limit. Queued messages show as **Sending…**
- A message still queued after 1 hour was never picked up by the background system. It MUST stop showing as **Sending…** and go back to the user to send, without needing the background system for that.
- If the queue can't be reached, the messages stay `approved` on `/send`, and the user is told to send them from there.
- This applies to both plans. Sending a single message stays immediate.

**Acceptance criteria**

- [x] Given a Growth user who approves 30 drafts at once, then the request returns within 10 s and all 30 are sent with at least 20 s between connection requests.
- [x] Given a queued message that is edited before its turn, then it isn't sent.
- [x] Given a job retried after a message was sent, then that message isn't sent again.
- [x] Given the weekly limit is reached part-way, then the rest are shown as **Waiting to send** and go out by themselves later (PLN-8).

### PLN-10 — Admin: set the plan by hand

The Billing panel on `/admin/user/{id}` MUST show the effective plan and where it comes from (*set by admin*, *Stripe*, *chosen for trial* or *default*), and let an admin choose **Starter**, **Growth** or **Follow Stripe** (clears the override), with an optional note.

- Each change writes a `BillingEvent` (`plan_changed`) with the admin's ID, old and new plan, and note.
- An override doesn't change what Stripe charges. If it differs from a paid user's Stripe plan, the panel MUST say so.
- The `/admin/user` list MUST have a **Plan** column and filter.
- Non-admins get 404, as for the other admin billing routes.

**Acceptance criteria**

- [x] Given an exempt user, when an admin sets Growth, then their approval limit is 30 from 00:00 UTC, and a `plan_changed` event exists.
- [x] Given a paid Starter user set to Growth, then limits are Growth's from 00:00 UTC, Stripe is not called, and the panel shows the mismatch.
- [x] Given that user is set to **Follow Stripe**, then they are back on Starter from 00:00 UTC.
- [x] Given a non-admin, then the route returns 404.

## 6. Invariants touched

- **INV-2 Approval before send.** Unchanged; checked again when a queued message is sent.
- **INV-5 Daily cap. Changes** from 15 to the plan's limit. Still per campaign per UTC day, under the per-campaign lock.
- **INV-10 Daily approval cap. Changes** from 15 to the plan's limit. Still atomic.
- **INV-11 Pay to use.** Unchanged. The plan sets limits, never access.
- **New: INV-12 Connection request cap.** No LinkedIn account sends more connection requests through the app than its owner's plan allows per UTC day, or more than its weekly limit in 7 UTC days.

## 7. Design

### Data model

Each part adds its own columns. Part 1 (`0020_payment_plans`): the `UserBilling` and `Campaign` fields. Part 3: `OutreachMessage` and `InvitationUsage`.

```prisma
model UserBilling {
  // …existing fields
  /// starter | growth. Chosen for the free period, then set from the Stripe product.
  plan         String?
  /// starter | growth. Set by an admin; wins over `plan`. Null: follow `plan`.
  planOverride String?
  /// The effective plan before the latest change; applies until the end of
  /// planChangedAt's UTC day. A second change that day leaves both as they are.
  /// Both are cleared when a payment ends a hold (PLN-5).
  previousPlan  String?
  planChangedAt DateTime?
}

model Campaign {
  /// Optional lower cap for this campaign. Null: the plan's limit.
  dailyDiscoverLimit Int?   // was Int @default(15); existing 15s become null
}

model OutreachMessage {
  /// Set while a background send is queued (PLN-9).
  sendQueuedAt DateTime?
  /// Set while a send is in progress: nothing else can send or change the message.
  sendStartedAt DateTime?
  /// Set while the message waits for a limit (PLN-8): don't send before this.
  sendAfter    DateTime?
  /// daily_limit | weekly_limit | linkedin_limit | gave_up. Picks the text shown.
  sendWaitReason String?
}

/// Connection requests per LinkedIn account per UTC day. No foreign key, so
/// rows survive the account being unlinked.
model InvitationUsage {
  id           String    @id @default(cuid())
  accountId    String
  day          DateTime  @db.Date
  count        Int       @default(0)
  /// LinkedIn or Unipile refused more requests until this time.
  blockedUntil DateTime?
  /// First refusal of the current run of refusals; the app gives up 7 days later.
  refusedSince DateTime?
  /// When the next background send from this account may start (PLN-9).
  nextTurnAt   DateTime?
  updatedAt    DateTime  @updatedAt

  @@unique([accountId, day])
}
```

- Existing subscribers get `plan` = `starter` in the migration (any row with a `stripeSubscriptionId`): they bought the only plan there was.
- `InvitationUsage` is seeded from the last 7 days of `invitation_sent` audit events for each user's linked account, so the weekly limit is right from day one.
- `BillingEvent` gains the type `plan_changed` (plans in `data`).

### Configuration

Limits are in `src/config/plans.ts` (PLN-1). Prices are in Stripe. There is **one new environment variable**:

| Variable | Status | Value |
| --- | --- | --- |
| `STRIPE_PRICE_ID` | Existing, unchanged | The **Starter** price (today's AUD $99/month) |
| `STRIPE_PRICE_ID_GROWTH` | **New** | The **Growth** price (`price_…`), on its own Stripe product. Without it, Growth isn't offered in the forms |

As with the other Stripe variables, test mode and live mode have different IDs. No product IDs are configured: the app reads both prices from Stripe (`GET /v1/prices/{id}`, cached), which gives each plan's product (PLN-3) and the amount to show (PLN-5).

Billing counts as configured (PAY-11) with the secret key, the webhook secret and the Starter price.

### API

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| POST | `/api/v1/register` | existing + `plan?` | as today | 400 invalid plan |
| GET | `/api/v1/billing` | — | existing + `plan`, `planSource`, `plans[]` (price, limits) | — |
| POST | `/api/v1/billing/plan` | `{ plan }` | billing info | 400; 409 `plan_change_not_allowed` unless `free` |
| POST | `/api/v1/billing/checkout` | `{ plan }` | `{ url }` | 400; 409 `already_subscribed` |
| POST | `/api/v1/messages/approve-all` | as today | `{ queued, waiting, notQueued, sent, simulated, limitSkipped, failed, usage }` | 429 |
| GET | `/api/v1/limits/invitations` | — | day and week: limit, used, remaining; `nextSendAt` | — |
| POST | `/api/admin/billing/:userId/plan` | `{ plan: "starter" \| "growth" \| null, note? }` | effective plan and source | 400, 404 |

`/billing/plan` joins the on-hold allow-list (PAY-6) so that it returns its own 409 rather than a 402.

### Modules and UI

- `config/plans.ts` (new): the limits. No server-only imports, so the UI can use it.
- `modules/billing/plans.ts` (new): `getUserPlan`, prices from Stripe, product ↔ plan mapping.
- `modules/billing/stripe.ts`: checkout by plan; webhooks set `plan`. `admin.ts`: override. `emails.ts`, `banner.ts`: wording.
- `modules/limits/approvals.ts`: limit from the plan. `modules/limits/invitations.ts` (new): reserve, release, block.
- `modules/prospects/service.ts`, `modules/campaigns/schema.ts`: campaign limit from the plan, optional campaign cap.
- `modules/integrations/unipileProvider.ts`: reserve before `sendRelationRequest`; map 403 and 429 to "waiting".
- `modules/outreach/service.ts`: `approveAndSendDrafts` approves, then queues.
- UI: `PlanForm` (new; hold screen, `/billing`), plan choice in `RegisterForm`, `BillingPanel`, `ApprovalUsage`, `DraftQueue`, `SendQueue`. The copy that says "15" in `CampaignForm`, `ProspectDiscoveryBar`, `CampaignOverview`, `/prospects` and `/targeting` reads the plan's limit.

### Background jobs

- New `outreach/send.requested`: concurrency 1 per LinkedIn account. For each message: a step that reserves its turn (`nextTurnAt`), a sleep until then, and the send step. Turns are kept in the database because Inngest's concurrency limit doesn't count sleeping runs, so two bulk sends would overlap. The send step isn't retried after an unclear failure (timeout, 5xx).
- New hourly cron `outreach/resume-waiting`: for each LinkedIn account with messages whose `sendAfter` has passed, queues them as `outreach/send.requested`, oldest approval first, up to what the limits allow. A late run only delays sends.
- Discovery jobs don't change, apart from reading the limit from the plan.

### External providers

**Are 30 connection requests a day allowed?** Per day, yes. Every day of the week, no. From Unipile's v2 docs, [Provider limits](https://developer.unipile.com/v2.0/docs/provider-limits-and-restrictions) and [Rate limits](https://developer.unipile.com/v2.0/docs/rate-limits), read 2026-12-22:

| Rule | Figure | 30 a day? |
| --- | --- | --- |
| Unipile's default limiter, connection requests | 1 every 10 s, 50 per day | OK, if spaced (PLN-9) |
| LinkedIn, paid account (Premium, Sales Navigator, Recruiter) | 80–100 per day, **~200 per week** | OK per day; 7 days = 210, so capped at 200 (PLN-8) |
| LinkedIn, free account, **no note** | **~150 per week** | Doesn't apply: the app always sends a note |
| LinkedIn, free account, **with a note** | **~5 per month** | **No** (nor Starter's 15) |

- **These are Unipile's recommendations, not guarantees.** Unipile says LinkedIn doesn't publish its limits. Some third-party guides put the weekly limit nearer 100.
- **LinkedIn's rules.** LinkedIn's help pages are reported to prohibit third-party software that automates activity, and accounts can be restricted for it. We couldn't open those pages from the development environment to confirm the wording. This risk exists today; Growth doubles the volume. Spacing and the weekly cap reduce it but don't remove it.
- **Free LinkedIn accounts.** The app always sends a note, so a user without LinkedIn Premium can send only about 5 requests a month on any plan. The plan form MUST say that connection requests with a note need a paid LinkedIn account (Q3).
- **New accounts.** Unipile advises starting low for recent accounts or those with under ~150 connections (Q5).
- **Discovery volume.** Unipile's default is 100 calls per route per day **per LinkedIn account**, shared by all the user's campaigns. Discovery reads posts for about 2 candidates per prospect needed. One Growth campaign makes ~60 calls on its first pass, so **a second Growth campaign already goes over**, and three need ~180. Three Starter campaigns need ~90. Past 100, the remaining candidates are scored without the activity check, as today, so match quality drops but discovery still works. The search budget (60 pages a day) covers three campaigns at one 3-pass chain each (45 pages).
- **More prospects than requests.** Three Growth campaigns can find 90 prospects a day, but the user can send 30 connection requests. The rest wait in the draft queue, and each has already cost AI scoring and drafting.

**Demo mode:** nothing is sent, so `InvitationUsage` isn't touched. Without Stripe there is no plan form, and everyone is on Starter limits unless overridden.

## 8. Tasks

One PR each, in this order. Growth must not go on sale before step 3 ships.

1. **Plans and limits**
   - [x] Migration `0020_payment_plans`, `src/config/plans.ts` and its test, `getUserPlan`
   - [x] Approval limit (PLN-1) and prospects per campaign (PLN-7) by plan
   - [x] Admin override, column and filter (PLN-10)
   - [x] Replace hard-coded "15" in the UI
2. **Stripe and the forms**
   - [x] Checkout by plan and product mapping (PLN-3, PLN-5)
   - [x] Sign-up choice and switching (PLN-4); plan form; emails and banner
   - [x] `docs/stripe-setup.md`: Growth product and price, `STRIPE_PRICE_ID_GROWTH`; portal plan switching stays off (PLN-6 is parked)
3. **Sending**
   - [x] `InvitationUsage`, limits and block (PLN-8)
   - [x] Waiting list, automatic sending and the texts (PLN-8)
   - [x] Background bulk send (PLN-9)
4. **Follow-up, own spec and PR:** at most 3 active campaigns per user, on both plans
5. **Verify and fold back** (with each PR)
   - [x] Part 1: `tests/plans.test.ts`; part 2: `tests/plan-billing.test.ts`; part 3: `tests/sending-limits.test.ts`
   - [x] Update `product.md` (INV-5, INV-10, INV-12, CAMP-3, DISC, SEND, PAY) and README

## 9. Open questions

Open:

- **Q6. How does a paying user change plan?** PLN-6 is parked. To settle: when an upgrade starts, Stripe's portal or our own page, when a downgrade starts, and what happens if an upgrade payment fails.

Open, with a proposal that stands unless changed:

- **Q3. What about users on a free LinkedIn account?** Proposed: warn them in the plan form. The alternative is sending requests **without a note** for them (~150 a week), but that drops the personalised note, so it needs its own spec.
- **Q5. Should new LinkedIn accounts ramp up** (say 10 a day in week one)? Proposed: not in this version.

Resolved (2026-12-22):

- **Q1. Growth's price** is set in Stripe and read from there; the app only needs `STRIPE_PRICE_ID_GROWTH`. Starter stays at AUD $99/month.
- **Q2. The prospect limit is per campaign**, not per user: 15 on Starter, 30 on Growth. A limit of 3 active campaigns on both plans follows in its own PR.
- **Q4. Starter keeps sending** connection requests, 15 a day. Both plans' limits are configurable in one file.

## 10. Implementation notes

**Part 1**

- Plan logic is in `src/modules/billing/plans.ts`. Every limit check goes through `getUserPlanLimits`.
- The plan in force at the start of the day is kept in `previousPlan`; later changes the same day don't replace it.
- The admin list's **Plan** column and filter use the *chosen* plan (what applies from the next 00:00 UTC). The column says "from 00:00 UTC" while a change is pending.
- The campaign form no longer sends `dailyDiscoverLimit`; a missing value keeps the campaign's own cap.

**Part 2**

- `prices.ts` reads prices and products (cached 10 minutes); `switchPlan.ts` is the free-period switch; the REST client moved to `stripeClient.ts`.
- A subscription on a configured price is matched without reading Stripe's prices, so a price outage only fails webhooks for other prices.
- `plan` is set only from a started subscription (`trialing`, `active`, `past_due`), not an `incomplete` one whose first payment hasn't gone through.
- The plan in a sign-up request is ignored when sign-ups aren't billed, so nobody can give themselves Growth limits for free.
- Plan changes by the user and by Stripe are also logged as `plan_changed`, with `source` in `data`.
- The first-charge text on `/billing` no longer names an amount: a subscriber may be on an older price.

**Part 3**

- Limits are in `modules/limits/invitations.ts`, texts in `invitationText.ts`, the queue in `modules/outreach/sendQueue.ts`, the jobs in `inngest/functions/send.ts`.
- A send claims the message first (`sendStartedAt`), so two senders can't send it twice. A claim older than 5 minutes was cut off and no longer counts.
- Older waiting messages also hold back today's remaining requests, so a newly approved message can't take their place.
- In a bulk send, those past the limit show **Waiting to send** at once but are still tried, because a message to an existing connection isn't a connection request.
- After a refusal, one request is tried at a time until LinkedIn accepts one. A 429 on the profile lookup counts as a refusal too, because nothing can be sent without it.
- The hourly job runs at 5 past. Waiting messages go back to the user when it finds them on hold, so someone who pays within that hour keeps them waiting. Sends still queued after 12 hours are taken to be lost and go back to the user.
- `/drafts` and `/send` show the last error of an approved message, because a background send has no page to show it on.
- A single send is immediate and doesn't wait for a turn. It can fall within 20 s of a background one.
- After a timeout the message is `failed`, as before, and its request stays counted.

## 11. Changelog

- 2026-12-22 — Draft created.
- 2026-12-22 — Q1, Q2 and Q4 resolved: prospects per campaign (not per user); limits in `src/config/plans.ts`; prices and products read from Stripe, so `STRIPE_PRICE_ID_GROWTH` is the only new variable; 3-active-campaign limit split into its own PR.
- 2026-12-23 — PLN-1 review: limit keys renamed to `connectionRequestsPerUserPerDay` / `PerWeek`; plan changes take effect at the next 00:00 UTC instead of at once.
- 2026-12-23 — Weekly connection request limit set to 200 (was 150) on both plans.
- 2026-12-23 — PLN-2 to PLN-5 reviewed. Added: a plan paid for to end a hold applies at once.
- 2026-12-23 — PLN-6 parked (Q6).
- 2026-12-23 — PLN-7 reviewed. PLN-8: messages over a limit now wait and are sent automatically, with clear texts for each cause.
- 2026-12-23 — PLN-8 reviewed. Relinking LinkedIn can reset the counts: accepted as a known gap.
- 2026-12-23 — Approved. Renumbered from 009 (taken by inbox campaign tags). Part 1 built.
- 2026-12-23 — Part 2 built (PLN-3, PLN-4, PLN-5).
- 2026-12-23 — Part 3 built (PLN-8, PLN-9). Added columns `sendStartedAt` and `nextTurnAt`. PLN-6 stays parked.
- 2026-12-24 — PLN-9: a message still queued after 1 hour goes back to the user. The 12-hour cleanup runs in Inngest, so it could not help when Inngest itself was not running the sends.
