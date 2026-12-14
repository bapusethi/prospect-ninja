# Prospect Ninja

AI-assisted LinkedIn prospecting with a human-approved send workflow (formerly Outreach Studio in early MVP branding). Inspired by products like HeyReach, but messages never leave the queue until a person approves the exact draft.

This MVP does **not** scrape LinkedIn, automate a browser, or collect LinkedIn passwords. Discovery and send go through a provider adapter. Until you supply an official API (for example HeyReach), the app uses a labelled **demo provider** with sample data. Demo send attempts are stored as `demo_recorded` and are never shown as real LinkedIn deliveries.

## Stack

- Next.js 15 App Router, React, TypeScript, CSS Modules
- PostgreSQL + Prisma
- Auth.js (email + password, JWT sessions)
- OpenAI (optional; template drafts if no key)
- Vercel Cron for daily discovery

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
| `CRON_SECRET` | Yes for Vercel Cron | Bearer token for `/api/jobs/discover` |
| `ADMIN_EMAILS` | For `/admin` | Comma-separated emails of signed-in users allowed into `/admin` and `/api/admin`. Empty means nobody |
| `SMTP_HOST` | For password reset email | `smtp.resend.com`. Empty: reset emails are logged to the server console instead (in production, an error is logged and nothing is sent) |
| `SMTP_PORT` | No | `465` (implicit TLS, default); any other port uses STARTTLS |
| `SMTP_USER` / `SMTP_PASS` | With `SMTP_HOST` | Resend: user `resend`, password = API key |
| `EMAIL_FROM` | No | Defaults to `Prospect Ninja <no-reply@{AUTH_URL hostname}>`. The domain must be verified in Resend |
| `HEYREACH_API_KEY` | No | Official send later; demo provider is used when empty |
| `HEYREACH_API_BASE_URL` | No | Only when HeyReach is wired |

Never put API keys in client components. Do not commit `.env` or `.env.local`.

## Daily discovery

- Max **15** new prospects per campaign per day (`dailyDiscoverLimit`, hard-capped).
- Duplicates skipped by LinkedIn URL and provider external ID.
- **Deleting a prospect** (Prospects list or prospect page, or `DELETE /api/v1/prospects/{id}`) also deletes its draft. If it was discovered today, its slot goes back to today's quota so you can discover someone else. Deleted people are remembered as `discarded` and never discovered again, in any of your campaigns. Prospects already contacted (sent / invitation sent / demo recorded) can't be deleted.
- Local: `npm run job:discover`
- Vercel: cron hits `GET /api/jobs/discover` with `Authorization: Bearer $CRON_SECRET`

## Daily approval limit

- Max **15** message approvals per user per UTC day, from the Draft Queue, the message review page or the API. Resets at 00:00 UTC.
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

## Deploy (Vercel)

1. Create a hosted Postgres database (this project uses Supabase).
2. Set every required env var above on the Vercel project (Production and Preview).
3. If that database has not already received Prisma migrations, run `npx prisma migrate deploy` against it. Do not use `migrate reset`.
4. Deploy. `vercel.json` already schedules daily discovery; `CRON_SECRET` must be set so Vercel Cron can authorize.

## Rules encoded in the product

- Private routes require a session.
- Send requires `approved` status, `approvedAt`, and a body hash that still matches the approved text.
- Any edit clears approval.
- At most 15 approvals per user per UTC day.
- Demo provider cannot mark a message as `sent`.
