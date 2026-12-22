# 009 — Payment plans (Starter and Growth)

- **Status:** Draft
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
- A plan builder in the admin UI. Limits live in code.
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

### PLN-1 — The plans

| | Starter | Growth |
| --- | --- | --- |
| New prospects per user per UTC day | **15** | **30** |
| Message approvals per user per UTC day | **15** | **30** |
| Connection requests per LinkedIn account per UTC day | **15** | **30** |
| Connection requests per LinkedIn account in any 7 UTC days | **150** | **150** |
| Price | AUD $99/month | Q1 |

- The plans MUST be defined once, in `src/modules/billing/plans.ts`. No other code or UI text may hard-code 15 or 30.
- The approval limit rises with the plan because every connection request needs an approval (INV-2). With 15 approvals, 30 requests a day would be impossible.
- Limits MUST be read when they are checked, so a plan change applies to the next check. Usage already counted today stays counted: a user who used 20 and drops to Starter has 0 left, not −5.

**Acceptance criteria**

- [ ] Given a Growth user with 15 approvals today, when they approve a 16th message, then it succeeds; the 31st returns 429 `daily_approval_limit`.
- [ ] Given a Starter user, then the 16th approval returns 429, as today.
- [ ] Given a user with 20 approvals today who moves from Growth to Starter, then `GET /api/v1/limits/approvals` returns limit 15, remaining 0.

### PLN-2 — Where the plan is stored

`UserBilling` MUST hold two nullable fields:

- **`plan`**: chosen by the user for their free period, then set from Stripe.
- **`planOverride`**: set by an admin.

The **effective plan** is `planOverride ?? plan ?? "starter"`. One function (`getUserPlan(userId)`) computes it, and every limit check uses it. A user with no `UserBilling` row, an exempt user, and every user when Stripe isn't configured are all Starter unless an admin overrides them.

The plan never decides access. That stays with the billing state (spec 006): an override to Growth doesn't lift a hold.

**Acceptance criteria**

- [ ] Given a user with no billing row, then their plan is Starter.
- [ ] Given `plan = starter` and `planOverride = growth`, then every limit is Growth's.
- [ ] Given an `on_hold` user with `planOverride = growth`, then they are still on hold.

### PLN-3 — The Stripe product decides the plan

Each plan has its own Stripe **product**. When a webhook links or changes a subscription, the app MUST set `plan` from the subscription item's product (`items.data[0].price.product`).

- It matches on the product, not the price, so a price change in Stripe doesn't orphan existing subscribers.
- An unknown product MUST leave `plan` as it is and log an error. It MUST NOT fail the webhook.
- Stripe doesn't guarantee event order. For `customer.subscription.created` and `.updated`, the handler MUST read the current subscription from Stripe instead of trusting the event's copy, so a late event can't restore an old plan.
- When a subscription ends, `plan` is kept, so the plan form can preselect it (PLN-5).
- Webhooks MUST NOT write `planOverride`.

**Acceptance criteria**

- [ ] Given a user who completes Checkout for the Growth product, then `plan` is `growth` once the webhook is processed.
- [ ] Given a subscription changed to the Starter product in the Stripe dashboard, then `plan` becomes `starter`.
- [ ] Given two `updated` events delivered in reverse order, then `plan` matches what Stripe has now.
- [ ] Given an unknown product, then the webhook returns 200, `plan` is unchanged and an error is logged.
- [ ] Given an admin override, when any webhook arrives, then the override is unchanged.

### PLN-4 — Choosing a plan for the free period

- When new sign-ups get a free period (`BILLING_ENFORCED=true` with Stripe configured), the sign-up form MUST ask which plan to try. Starter is preselected and no card is needed. The choice is saved as `plan`, and its limits apply at once.
- During the free period the user MUST be able to switch plan on `/billing`, without a card. Switching doesn't change `freePeriodEndsAt`: there is one free period, not one per plan.
- When sign-ups don't get a free period, the form doesn't ask.
- An existing user whose first end date is set by an admin (PAY-2) starts on Starter and can switch the same way.

**Acceptance criteria**

- [ ] Given a sign-up that picks Growth, then `plan` is `growth`, the state is `free`, and they can discover 30 prospects that day.
- [ ] Given a `free` user on day 5 who switches to Growth, then the limits change at once and the end date doesn't.
- [ ] Given a `paid` or `on_hold` user, when they call the switch route, then 409 `plan_change_not_allowed` and nothing changes.
- [ ] Given an invalid plan at sign-up, then 400 and no user is created.

### PLN-5 — The plan form, and paying

The hold screen (PAY-5) and `/billing` MUST show a **plan form** to any user who can subscribe: both plans side by side, with price and limits, and one button each. The plan they last had is preselected and labelled *"Your trial plan"* or *"Your previous plan"*.

- Choosing a plan opens Stripe Checkout for that plan's price. `POST /api/v1/billing/checkout` takes `{ plan }`; a missing or unknown plan is 400.
- A `free` user may subscribe early to either plan. As in PAY-3, the first charge is at `freePeriodEndsAt`.
- An `on_hold` user is charged at once. There is no second free period, even on the other plan.
- Opening Checkout MUST NOT change `plan`. Only the webhook does (PLN-3), so abandoning it changes nothing.
- An `on_hold` user with an override still picks and pays for either plan. The override only affects limits.
- The free-period banner, reminder email and hold email MUST say *"Choose a plan"* and link to `/billing`, instead of quoting a single price.

**Acceptance criteria**

- [ ] Given a user whose Growth trial just ended, when they open `/dashboard`, then they see the plan form with Growth preselected.
- [ ] Given that user picks Starter and pays, then they are `paid` on Starter.
- [ ] Given a user who abandons Checkout, then their plan and state are unchanged.
- [ ] Given `POST /billing/checkout` without a plan, then 400 and no Stripe call.

### PLN-6 — Changing plan while paying

A `paid` user changes plan in the **Stripe Customer Portal** (**Manage billing**), like cancelling today. Portal settings:

- **Upgrade:** at once, with the prorated difference invoiced immediately.
- **Downgrade:** at the end of the billing period ("Manage downgrades" in the portal, off by default).

The app only reacts to the webhook (PLN-3). Stripe's docs don't say how a scheduled downgrade behaves while a subscription is `trialing`; this MUST be checked in test mode before launch, and the result written in §10.

**Acceptance criteria**

- [ ] Given a paid Starter user who upgrades, then Growth limits apply as soon as the webhook arrives.
- [ ] Given a paid Growth user who downgrades mid-month, then they keep Growth until the period ends, then get Starter.
- [ ] Manual: a downgrade during `trialing` was tried in Stripe test mode and the behaviour recorded.

### PLN-7 — Prospects per day: per user, by plan

The daily prospect limit MUST apply to the **user**, across all their campaigns. Today it is per campaign, so three campaigns already get 45 a day. With a per-campaign limit, a Starter user could match Growth just by adding a campaign.

- Usage is the sum of today's `DiscoveryRun.discoveredCount` over the user's campaigns. It is checked before any paid search (DISC-2) and again when prospects are inserted, under a **per-user** advisory lock taken before the per-campaign one.
- `Campaign.dailyDiscoverLimit` becomes an optional lower cap for one campaign. Empty means "whatever the plan allows". Existing values of 15 (the old maximum, which the form always saves) MUST be migrated to empty; otherwise a Growth user's old campaigns would stay at 15.
- **Scheduled discovery** MUST share the limit between the user's active campaigns: `floor(limit / campaigns)` each, with the remainder going to the oldest first. Otherwise the first campaign to run takes everything. With more campaigns than the limit, the oldest get 1 each and the rest are skipped that day.
- **Manual discovery** may use all the user has left.
- Deleting a prospect found today still gives its slot back.

**Acceptance criteria**

- [ ] Given a Growth user with one campaign, then discovery adds up to 30 prospects in a day.
- [ ] Given a Starter user with 3 active campaigns, when scheduled discovery runs, then each adds at most 5.
- [ ] Given a Starter user with 15 prospects from campaign A today, when they discover for campaign B, then `quotaReached` and no Unipile or AI call.
- [ ] Given two campaigns of one user finishing at the same moment, then the total never exceeds the limit.
- [ ] Given a campaign saved with 15 before the migration, when its owner moves to Growth, then it can find 30.

### PLN-8 — Connection request limits

Connection requests MUST be counted per **LinkedIn account** (Unipile `account_id`), because that is what LinkedIn limits, and unlinking and relinking must not reset the count. Both limits in PLN-1 apply: the plan's daily limit, and 150 over the current and previous 6 UTC days.

**Why 150 a week:** 30 a day for 7 days is 210, over every weekly figure Unipile gives (see §7, *External providers*). 150 allows 30 a day on 5 days out of 7.

- A slot is reserved atomically just before the request is sent. It is given back only if LinkedIn or Unipile clearly refused it (a 4xx). After a timeout or 5xx it stays used, because the request may have gone out.
- Messages to people already connected are chats, not connection requests. They don't count and aren't blocked.
- At a limit, the message MUST stay `approved` and unsent, with the reason and the time it can next be sent. It MUST NOT become `failed`, which would need a new approval and use another slot.
- If LinkedIn itself says the account's limit is reached (403 `provider/usage_limit_reached`) or Unipile returns 429, the message also stays `approved`, and the app MUST stop sending connection requests from that account: until `retry-after` for Unipile's own 429, otherwise for 24 hours.
- `/send` and `/drafts` MUST show the day's and week's usage.
- Requests sent outside the app aren't visible to us and don't count. The UI SHOULD say so.

**Acceptance criteria**

- [ ] Given a Growth account that sent 30 requests today, then the 31st isn't sent, its message stays `approved`, and no slot is used.
- [ ] Given a Growth account that sent 30 a day for 5 days, then the next request is refused on day 6 with the date it can be sent.
- [ ] Given an account at its limit, when the user sends to someone they are connected to, then it goes out as a chat.
- [ ] Given 20 sends at once with 5 slots left, then exactly 5 requests go out.
- [ ] Given Unipile returns 403 `usage_limit_reached`, then the message stays `approved` and later queued requests from that account aren't attempted.
- [ ] Given a request that times out, then its slot stays used.

### PLN-9 — Bulk sends run in the background

**Approve & send** for many drafts MUST approve them in the request, then queue the sends as a background job. Unipile allows **one connection request every 10 seconds**, so 30 take at least 5 minutes. Today they are sent 1.5 s apart inside one web request, which would hit that limit and time out.

- Sends for one LinkedIn account run one at a time, with a random gap of 20–60 seconds before each connection request. Unipile asks for irregular spacing.
- Each send goes through the existing `sendMessage`, so INV-2 is checked again at that moment. A message edited or rejected while queued isn't sent. A user who goes on hold while messages are queued sends nothing (PAY-6).
- A retried job MUST NOT send a message twice.
- The response reports how many were queued and how many were skipped at the approval limit. Queued messages show as **Sending…**
- If the queue can't be reached, the messages stay `approved` on `/send`, and the user is told to send them from there.
- This applies to both plans. Sending a single message stays immediate.

**Acceptance criteria**

- [ ] Given a Growth user who approves 30 drafts at once, then the request returns within 10 s and all 30 are sent with at least 20 s between connection requests.
- [ ] Given a queued message that is edited before its turn, then it isn't sent.
- [ ] Given a job retried after a message was sent, then that message isn't sent again.
- [ ] Given the weekly limit is reached part-way, then the rest stay `approved` with the reason shown.

### PLN-10 — Admin: set the plan by hand

The Billing panel on `/admin/user/{id}` MUST show the effective plan and where it comes from (*set by admin*, *Stripe*, *chosen for trial* or *default*), and let an admin choose **Starter**, **Growth** or **Follow Stripe** (clears the override), with an optional note.

- Each change writes a `BillingEvent` (`plan_changed`) with the admin's ID, old and new plan, and note.
- An override doesn't change what Stripe charges. If it differs from a paid user's Stripe plan, the panel MUST say so.
- The `/admin/user` list MUST have a **Plan** column and filter.
- Non-admins get 404, as for the other admin billing routes.

**Acceptance criteria**

- [ ] Given an exempt user, when an admin sets Growth, then their next approval check uses 30, and a `plan_changed` event exists.
- [ ] Given a paid Starter user set to Growth, then limits are Growth's, Stripe is not called, and the panel shows the mismatch.
- [ ] Given that user is set to **Follow Stripe**, then they are back on Starter.
- [ ] Given a non-admin, then the route returns 404.

## 6. Invariants touched

- **INV-2 Approval before send.** Unchanged; checked again when a queued message is sent.
- **INV-5 Daily cap. Changes** from 15 per campaign to the plan's limit **per user** per UTC day, under a per-user lock.
- **INV-10 Daily approval cap. Changes** from 15 to the plan's limit. Still atomic.
- **INV-11 Pay to use.** Unchanged. The plan sets limits, never access.
- **New: INV-12 Connection request cap.** No LinkedIn account sends more connection requests through the app than its owner's plan allows per UTC day, or more than 150 in 7 UTC days.

## 7. Design

### Data model

Migration `0019_payment_plans`:

```prisma
model UserBilling {
  // …existing fields
  /// starter | growth. Chosen for the free period, then set from the Stripe product.
  plan         String?
  /// starter | growth. Set by an admin; wins over `plan`. Null: follow `plan`.
  planOverride String?
}

model Campaign {
  /// Optional lower cap for this campaign. Null: the plan's limit.
  dailyDiscoverLimit Int?   // was Int @default(15); existing 15s become null
}

model OutreachMessage {
  /// Set while a background send is queued (PLN-9).
  sendQueuedAt DateTime?
}

/// Connection requests per LinkedIn account per UTC day. No foreign key, so
/// unlinking and relinking the account doesn't reset the count.
model InvitationUsage {
  id           String    @id @default(cuid())
  accountId    String
  day          DateTime  @db.Date
  count        Int       @default(0)
  /// LinkedIn or Unipile refused more requests until this time.
  blockedUntil DateTime?
  updatedAt    DateTime  @updatedAt

  @@unique([accountId, day])
}
```

- Existing subscribers get `plan` = `starter` in the migration (any row with a `stripeSubscriptionId`): they bought the only plan there was.
- `InvitationUsage` is seeded from the last 7 days of `invitation_sent` audit events for each user's linked account, so the weekly limit is right from day one.
- `BillingEvent` gains the type `plan_changed` (plans in `data`).

### Configuration

| Variable | Notes |
| --- | --- |
| `STRIPE_PRICE_ID_STARTER` | Falls back to the existing `STRIPE_PRICE_ID`, so deploying doesn't switch billing off |
| `STRIPE_PRICE_ID_GROWTH` | Without it (or its product), Growth isn't offered in the forms |
| `STRIPE_PRODUCT_ID_STARTER` | The **existing** `Prospect Ninja` product, so current subscribers map to Starter |
| `STRIPE_PRODUCT_ID_GROWTH` | New product |

Billing counts as configured (PAY-11) with the secret key, the webhook secret and the Starter price.

### API

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| POST | `/api/v1/register` | existing + `plan?` | as today | 400 invalid plan |
| GET | `/api/v1/billing` | — | existing + `plan`, `planSource`, `plans[]` (price, limits) | — |
| POST | `/api/v1/billing/plan` | `{ plan }` | billing info | 400; 409 `plan_change_not_allowed` unless `free` |
| POST | `/api/v1/billing/checkout` | `{ plan }` | `{ url }` | 400; 409 `already_subscribed` |
| POST | `/api/v1/messages/approve-all` | as today | `{ queued, limitSkipped, failed, usage }` | 429 |
| GET | `/api/v1/limits/invitations` | — | day and week: limit, used, remaining; `nextSendAt` | — |
| POST | `/api/admin/billing/:userId/plan` | `{ plan: "starter" \| "growth" \| null, note? }` | effective plan and source | 400, 404 |

`/billing/plan` joins the on-hold allow-list (PAY-6) so that it returns its own 409 rather than a 402.

### Modules and UI

- `modules/billing/plans.ts` (new): plan definitions, `getUserPlan`, product ↔ plan mapping.
- `modules/billing/stripe.ts`: checkout by plan; webhooks set `plan`. `admin.ts`: override. `emails.ts`, `banner.ts`: wording.
- `modules/limits/approvals.ts`: limit from the plan. `modules/limits/invitations.ts` (new): reserve, release, block.
- `modules/prospects/service.ts`, `modules/campaigns/schema.ts`: per-user quota and lock, optional campaign cap, clamp to the plan.
- `modules/integrations/unipileProvider.ts`: reserve before `sendRelationRequest`; map 403 and 429 to "keep approved".
- `modules/outreach/service.ts`: `approveAndSendDrafts` approves, then queues.
- UI: `PlanForm` (new; hold screen, `/billing`), plan choice in `RegisterForm`, `BillingPanel`, `ApprovalUsage`, `DraftQueue`, `SendQueue`. The copy that says "15" in `CampaignForm`, `ProspectDiscoveryBar`, `CampaignOverview`, `/prospects` and `/targeting` reads the plan's limit.

### Background jobs

- New `outreach/send.requested`: concurrency 1 per LinkedIn account; one step per message, with a random `step.sleep` between them. The send step isn't retried after an unclear failure (timeout, 5xx).
- `schedule-campaign-discovery` includes each campaign's share (PLN-7) in its event.

### External providers

**Are 30 connection requests a day allowed?** Per day, yes. Every day of the week, no. From Unipile's v2 docs, [Provider limits](https://developer.unipile.com/v2.0/docs/provider-limits-and-restrictions) and [Rate limits](https://developer.unipile.com/v2.0/docs/rate-limits), read 2026-12-22:

| Rule | Figure | 30 a day? |
| --- | --- | --- |
| Unipile's default limiter, connection requests | 1 every 10 s, 50 per day | OK, if spaced (PLN-9) |
| LinkedIn, paid account (Premium, Sales Navigator, Recruiter) | 80–100 per day, **~200 per week** | OK per day; 7 days = 210, over |
| LinkedIn, free account, **no note** | **~150 per week** | 5 days a week at most |
| LinkedIn, free account, **with a note** | **~5 per month** | **No** (nor Starter's 15) |

- **These are Unipile's recommendations, not guarantees.** Unipile says LinkedIn doesn't publish its limits. Some third-party guides put the weekly limit nearer 100.
- **LinkedIn's rules.** LinkedIn's help pages are reported to prohibit third-party software that automates activity, and accounts can be restricted for it. We couldn't open those pages from the development environment to confirm the wording. This risk exists today; Growth doubles the volume. Spacing and the weekly cap reduce it but don't remove it.
- **Free LinkedIn accounts.** The app always sends a note, so a user without LinkedIn Premium can send only about 5 requests a month on any plan. The plan form MUST say that connection requests with a note need a paid LinkedIn account (Q3).
- **New accounts.** Unipile advises starting low for recent accounts or those with under ~150 connections (Q5).
- **Discovery at 30 a day.** Unipile's default is 100 calls per route per day. Discovery reads posts for each candidate, about 2 per prospect needed: ~60 calls on the first pass, and more on later passes. Growth can reach 100 on a day with many poor matches; remaining candidates are then scored without the activity check, as today. Search needs at most 15 pages a day in one 3-pass chain, within the budget of 60.

**Demo mode:** nothing is sent, so `InvitationUsage` isn't touched. Without Stripe there is no plan form, and everyone is on Starter limits unless overridden.

## 8. Tasks

One PR each, in this order. Growth must not go on sale before step 3 ships.

1. **Plans and limits**
   - [ ] Migration `0019_payment_plans`, `plans.ts`, `getUserPlan`
   - [ ] Approval limit by plan (PLN-1); per-user prospect limit and sharing (PLN-7)
   - [ ] Admin override, column and filter (PLN-10)
   - [ ] Replace hard-coded "15" in the UI
2. **Stripe and the forms**
   - [ ] Checkout by plan and product mapping (PLN-3, PLN-5)
   - [ ] Sign-up choice and switching (PLN-4); plan form; emails and banner
   - [ ] `docs/stripe-setup.md`: second product, new variables, portal plan switching; try a downgrade while `trialing` (PLN-6)
3. **Sending**
   - [ ] `InvitationUsage`, limits and block (PLN-8)
   - [ ] Background bulk send (PLN-9)
4. **Verify and fold back**
   - [ ] New `scripts/test-plans.ts`; extend `test-billing.ts`, `test-approval-limit.ts`, `test-discovery.ts`, `test-messages.ts`, `test-campaigns.ts`
   - [ ] Update `product.md` (INV-5, INV-10, INV-12, CAMP-3, DISC, SEND, PAY) and README

## 9. Open questions

- **Q1. What does Growth cost?** Blocks step 2. This spec assumes Starter keeps today's AUD $99/month.
- **Q2. Is the prospect limit per user?** Proposed: yes (PLN-7). It is a **cut for current users with more than one campaign**: three campaigns get 45 a day now and would get 15 on Starter. If that isn't wanted, put those users on Growth by override at launch.
- **Q3. What about users on a free LinkedIn account?** Proposed: warn them in the plan form. The alternative is sending requests **without a note** for them (~150 a week), but that drops the personalised note, so it needs its own spec.
- **Q4. Does Starter keep sending connection requests?** Proposed: yes, 15 a day, as now. The alternative is making sending a Growth-only feature, which would take it away from current users.
- **Q5. Should new LinkedIn accounts ramp up** (say 10 a day in week one)? Proposed: not in this version.

## 10. Implementation notes

*(Filled in during implementation.)*

## 11. Changelog

- 2026-12-22 — Draft created.
