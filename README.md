# Prospect Ninja

AI-assisted LinkedIn prospecting with a human-approved send workflow (formerly Outreach Studio in early MVP branding). Inspired by products like HeyReach, but messages never leave the queue until a person approves the exact draft.

This MVP does **not** scrape LinkedIn, automate a browser, or collect LinkedIn passwords. Discovery and send go through a provider adapter. Until you supply an official API (for example HeyReach), the app uses a labelled **demo provider** with sample data. Demo send attempts are stored as `demo_recorded` and are never shown as real LinkedIn deliveries.

## Stack

- Next.js 15 App Router, React, TypeScript, CSS Modules
- PostgreSQL + Prisma
- Auth.js (email + password, JWT sessions)
- OpenAI (optional; template drafts if no key)
- Inngest for daily discovery (cron fan-out, discovery passes, draft generation)

## Setup

1. Copy environment variables:

```bash
copy .env.example .env.local
```

2. Set `AUTH_SECRET` and `CRON_SECRET` to long random strings. Set `DATABASE_URL` (app / pooled) and `DIRECT_URL` (migrations / direct) to PostgreSQL. For Supabase, copy both from Project Settings → Database.

3. If you are using local PostgreSQL instead of Supabase, start it. This machine does not have Docker or a system Postgres install, so use the bundled local cluster:

```bash
npm run db:up
```

Leave that terminal open. Alternatively, `docker compose up -d` if Docker Desktop is available.

4. In a second terminal, migrate and run the app:

```bash
npm install
npm run db:deploy
npm run dev
```

Open http://localhost:3000, register, create an ICP campaign, then **Discover now**.

## Environment

| Name | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | App queries. Supabase transaction pooler, port 6543, `pgbouncer=true` |
| `DIRECT_URL` | Yes | Migrations and interactive transactions. Supabase session pooler or direct DB, port 5432 |
| `AUTH_SECRET` | Yes | Auth.js JWT signing |
| `AUTH_URL` | Yes in production | Local: `http://localhost:3000`. Vercel: `https://YOUR-PROJECT.vercel.app` |
| `AUTH_TRUST_HOST` | Yes on Vercel | `true` so Auth.js trusts the deployment host |
| `OPENAI_API_KEY` | No | OpenAI drafts; demo AI is used when empty |
| `OPENAI_MODEL` | No | Defaults to `gpt-4o-mini` |
| `AI_PROVIDER` | No | `auto` (default) or `openai`: OpenAI via the AI SDK; `anthropic`: Anthropic (needs `ANTHROPIC_API_KEY`); `legacy`: the original OpenAI SDK provider; `demo`: local templates |
| `CRON_SECRET` | For manual runs | Bearer token for running `/api/jobs/discover` by hand |
| `UNIPILE_DAILY_SEARCH_BUDGET` | No (default 60) | LinkedIn search requests discovery may make per linked account per UTC day |
| `ADMIN_EMAILS` | For `/admin` | Comma-separated emails of signed-in users allowed into `/admin` and `/api/admin`. Empty means nobody |
| `SMTP_HOST` | For password reset email | `smtp.resend.com`. Empty: reset emails are logged to the server console instead (in production, an error is logged and nothing is sent) |
| `SMTP_PORT` | No | `465` (implicit TLS, default); any other port uses STARTTLS |
| `SMTP_USER` / `SMTP_PASS` | With `SMTP_HOST` | Resend: user `resend`, password = API key |
| `EMAIL_FROM` | No | Defaults to `Prospect Ninja <no-reply@{AUTH_URL hostname}>`. The domain must be verified in Resend |
| `BILLING_ENFORCED` | No | `true`: new sign-ups get a 7-day free period end date, so they are billed (spec 006). That is all it does; users who already have an end date are billed either way |
| `STRIPE_SECRET_KEY` | With billing | Stripe secret key (`sk_test_…` in development). Server-only. Without this, the webhook secret and the Starter price, every user is exempt (the global off switch) |
| `STRIPE_WEBHOOK_SECRET` | With billing | Signing secret of the `/api/webhooks/stripe` endpoint (`whsec_…`) |
| `STRIPE_PRICE_ID` | With billing | The **Starter** recurring price, AUD $99/month (`price_…`) |
| `STRIPE_PRICE_ID_GROWTH` | No | The **Growth** recurring price (`price_…`), on its own Stripe product. Empty: Growth isn't offered to users |
| `FREE_PERIOD_DAYS` | No | Free period for new sign-ups. Default `7` |
| `PAYMENT_GRACE_DAYS` | No | Days a failed payment is tolerated before the hold. Default `30` |
| `HEYREACH_API_KEY` | No | Official send later; demo provider is used when empty |
| `HEYREACH_API_BASE_URL` | No | Only when HeyReach is wired |
| `APP_BASE_URL` | No | Origin the website's Log in and sign-up buttons use. Empty: this site's own `/login` and `/register` |
| `MARKETING_SHOW_DRAFTS` | No | `true`: show unapproved website pages, marked as drafts. Ignored in production |

Never put API keys in client components. Do not commit `.env` or `.env.local`.

## Daily discovery

- Max new prospects per campaign per day comes from the user's plan: **15** on Starter, **30** on Growth (see [Plans](#plans)). A campaign's `dailyDiscoverLimit` can only lower it.
- Duplicates skipped by LinkedIn URL and provider external ID.
- **Deleting a prospect** (Prospects list or prospect page, or `DELETE /api/v1/prospects/{id}`) also deletes its draft. If it was discovered today, its slot goes back to today's quota so you can discover someone else. Deleted people are remembered as `discarded` and never discovered again, in any of your campaigns. Prospects already contacted (sent / invitation sent / demo recorded) can't be deleted.
- Local: `npm run job:discover`
- Vercel: cron hits `GET /api/jobs/discover` with `Authorization: Bearer $CRON_SECRET`

## Daily approval limit

- Max message approvals per user per UTC day comes from the user's plan: **15** on Starter, **30** on Growth. Counts approvals from the Draft Queue, the message review page and the API. Resets at 00:00 UTC.
- Discovery and draft generation are not limited by it.
- Tests: `npm run test:approval-limit`. See [`specs/001-daily-approval-limit.md`](specs/001-daily-approval-limit.md).

## Admin impersonation

- Admins (`ADMIN_EMAILS`) open a user in `/admin` (`/admin/user/{id}`) and press **Impersonate** to see and use the app exactly as that user, with no restrictions.
- A purple banner with **Stop impersonating** shows on every page. Logging out also ends it. Admins can't impersonate themselves or other admins.
- Tests: `npm run test:impersonation`. See [`specs/002-admin-impersonation.md`](specs/002-admin-impersonation.md).

## Prompt playground

- The system prompt that writes outreach drafts lives in the database as numbered versions. One version is active, and every new draft uses it. If none is active, drafting uses the prompt in code (`DEFAULT_DRAFT_SYSTEM_PROMPT`). Migration `0013_system_prompts` seeds v1 from that prompt.
- Admins (`ADMIN_EMAILS`) open **Prompt playground** in the `/admin` sidebar (`/admin/prompts`). There they edit a prompt and generate a test draft for any prospect, optionally side by side with the active version. Test drafts use the prospect's cached LinkedIn posts only, and nothing is saved.
- **Save as new version** creates version N+1. **Save & make active** also makes it the version every new draft uses. **Activate** switches to any earlier version (rollback). Versions are never edited.
- Each `generated` audit event records the `promptVersion` that wrote the draft.
- Tests: `npm run test:system-prompts`. See [`specs/004-system-prompt-versions.md`](specs/004-system-prompt-versions.md).

## Password reset

- **Forgot password?** on `/login` opens `/forgot-password`. The user gets a link to `/reset-password?token=…` that works once and expires after 60 minutes. Setting a new password signs out every session for that user, and they sign in again.
- The response never says whether an email has an account. Limits: 10 requests per IP per hour, 3 links per account per hour (counted in the database).
- Email goes over SMTP through [Resend](https://resend.com) (free tier: 3,000/month, 100/day). Verify the `AUTH_URL` domain in Resend (SPF + DKIM) and **turn off click tracking** for it, otherwise the provider rewrites the reset link. A `*.vercel.app` domain can't be verified, so production needs a custom domain. Until a domain is verified, Resend only delivers to the account owner's own address.
- Locally, leave `SMTP_HOST` empty and the reset link is printed in the `npm run dev` output.
- Tests: `npm run test:password-reset`. See [`specs/005-password-reset.md`](specs/005-password-reset.md).

## Billing (payment firewall)

- **A user is billed only if they have a free period end date.** New sign-ups get one (sign-up + 7 days) when `BILLING_ENFORCED=true`; anyone else gets one when an admin sets it. Users without an end date are exempt: no banner, no emails, never held.
- A billed user picks **Starter** or **Growth** (see [Plans](#plans)) and pays by card through Stripe Checkout, any time before their end date (first charge on that date). Cards never touch our servers. A **Free period: N days left** banner shows on every page, in amber from 2 days left.
- When the free period ends without a card, the account is **on hold**: every page except `/billing` and `/settings` shows a hold screen, `/api/v1` answers `402 billing_required`, and scheduled discovery and draft jobs skip the user. Campaigns keep their active/paused setting and no data is lost. Adding a card lifts the hold as soon as Stripe's webhook arrives.
- A paying user whose card fails keeps access for 30 days (with a warning banner), then is on hold. Users cancel themselves in the Stripe Customer Portal; access lasts to the end of the paid month.
- Admins are exempt. In `/admin/user/{id}` the **Billing** panel sets or extends the end date (+7/+14/+30 days, or any date up to a year; a past date ends it) and has **Deactivate user**, which puts the user on hold and unlinks their LinkedIn at Unipile. On the `/admin/user` list, tick users and use **Set free period end…** to give them all the same date. The list has **Billing state**, **Free period ends** and **LinkedIn linked** columns, and filters such as *No end date (not billed)* and *On hold + LinkedIn linked*.
- Emails go out over the SMTP setup above: "moving to a paid plan" when a user gets their first end date, "N more days" on an extension, the reminder 2 days before the end, hold started, payment failed and grace ending.
- **Setup:** see [`docs/stripe-setup.md`](docs/stripe-setup.md) for the Stripe dashboard, webhooks and environment variables, for both development (test mode) and production (live mode), and for starting billing for existing users.
- Tests: `npm run test:billing` (Stripe and Unipile mocked). See [`specs/006-payment-firewall.md`](specs/006-payment-firewall.md).

## Plans

- Two plans, **Starter** and **Growth**. Their limits are in one file, [`src/config/plans.ts`](src/config/plans.ts): change a number there and deploy. `connectionRequestsPerUserPerDay` is also the daily approval limit; `connectionRequestsPerUserPerWeek` covers any 7 UTC days in a row.
- The plan is stored in `UserBilling`: `planOverride` (set by an admin) wins over `plan`. A user with neither is on Starter.
- Admins set it in the **Billing** panel on `/admin/user/{id}` (**Starter**, **Growth** or **Follow Stripe**). The user list has a **Plan** column and filters. It changes limits only: not access, and not what Stripe charges.
- A plan change starts at the next 00:00 UTC.
- New sign-ups pick the plan to try free, and can switch on `/billing` during the free period without a card. When it ends, the hold screen shows both plans with prices read from Stripe.
- The **Stripe product** a user subscribes to sets their plan, by webhook. When that payment ends a hold, the new limits start at once.
- A paying user can't change plan themselves yet: change their subscription in the Stripe dashboard, and the app follows.
- Growth is offered once `STRIPE_PRICE_ID_GROWTH` is set.
- **Sending:** at a connection request limit, or when LinkedIn refuses more, an approved message shows **Waiting to send** and goes out by itself later, oldest approval first. Bulk sends run in the background, 20–60 seconds apart. Both need Inngest (`outreach/send.requested`, and `outreach/resume-waiting` every hour); after deploying, check that both functions are listed in the Inngest dashboard.
- Tests: `npx vitest run tests/plans.test.ts tests/plan-billing.test.ts tests/sending-limits.test.ts`. See [`specs/010-payment-plans.md`](specs/010-payment-plans.md).

## Inbox campaigns

- Each inbox thread shows the campaign of its matching prospect, and the inbox can be filtered by any mix of campaigns and "No campaign".
- To fill in threads with no campaign: `npm run tag:inbox -- <user email> <campaign id>` lists them, and adding `--apply` saves. Add `--thread <threadId>` (repeatable) to pick threads. Threads that have a campaign are never changed.
- Tests: `npx vitest run tests/inbox-campaigns.test.ts`. See [`specs/009-inbox-campaign-tags.md`](specs/009-inbox-campaign-tags.md).

## Public website

- Pages: `/` (home, signed-out visitors), `/pricing`, `/privacy`, `/terms`. None is approved yet: `/` goes to `/login` and the others return 404.
- To review the drafts, run `npm run dev` with `MARKETING_SHOW_DRAFTS=true`. On a Vercel preview, anyone who can open the preview can read them.
- To publish a page, set its `approved` switch in `src/config/marketing.ts`. Pricing also needs a currency, and the legal pages must have no `[TO CONFIRM]` left (`src/components/marketing/legalContent.ts`).
- The price and pilot length there are display only. Keep them equal to the Stripe Starter price and `FREE_PERIOD_DAYS`.
- Tests: `npx vitest run tests/marketing.test.ts`, and `e2e/marketing.spec.ts` (add `MARKETING_SHOW_DRAFTS=true` to check the drafts). See [`specs/011-marketing-site.md`](specs/011-marketing-site.md).

## Browser tests (Playwright)

- `e2e/` holds the browser tests. CI runs them against a production build on every pull request; a failed run uploads the Playwright report as an artifact.
- Locally: start the local Postgres and stop `npm run dev` (both use `.next`), then:

```bash
npx playwright install chromium
npm run test:e2e
```

- The tests start their own server on port 3100 with demo providers. They use `DATABASE_URL` from the shell, or the `docker-compose.yml` database if it isn't set, and never `.env.local`. The database must be local and migrated.

## Deploy (Vercel)

1. Create a hosted Postgres database (this project uses Supabase).
2. Set every required env var above on the Vercel project (Production and Preview).
3. If that database has not already received Prisma migrations, run `npx prisma migrate deploy` against it. Do not use `migrate reset`.
4. Deploy. Daily discovery is scheduled by Inngest (8 am Sydney time), not Vercel Cron.

## Rules encoded in the product

- Private routes require a session.
- Send requires `approved` status, `approvedAt`, and a body hash that still matches the approved text.
- Any edit clears approval.
- At most 15 (Starter) or 30 (Growth) approvals per user per UTC day.
- Demo provider cannot mark a message as `sent`.
