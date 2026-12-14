# 005 — Password reset by email

- **Status:** Implemented
- **Owner:**
- **Created:** 2026-12-13
- **Related:** product.md §3 (INV-8), §4.1 (AUTH-1, AUTH-2, AUTH-4), §7 (NFR-1); spec 002 (impersonation); `src/auth.ts`, `src/auth.config.ts`, `src/lib/session.ts`, `src/lib/rateLimit.ts`

## 1. Problem

A user who forgets their password has no way back into their account. There is no "Forgot password?" link, the app sends no email at all, and the only fix today is an admin editing `passwordHash` by hand in `/admin`. That is slow, needs a bcrypt hash generated outside the app, and puts the admin in the position of knowing (or choosing) the user's new password.

## 2. Goals

- A user can reset their own password from the login page with only access to their email inbox, in under two minutes.
- Email is sent through a **free-tier** provider that works from Vercel serverless functions, with no paid plan and no long-lived worker.
- Reset links are single-use, short-lived, and useless if leaked from the database.
- After a reset, every existing session for that user is signed out.
- The flow never reveals whether an email address has an account.
- Works locally without an email provider (dev mode logs the link instead of sending).

## 3. Non-goals

- Email verification at registration, or changing the account email.
- Changing the password while signed in (from `/settings`). Worth a follow-up spec; the session-revocation part of this spec (PWR-7) is reusable for it.
- Magic-link or passwordless sign-in.
- Marketing or notification emails of any kind. This spec adds the email module only for transactional auth mail.
- Admin-triggered resets from `/admin`.
- A distributed rate limiter (Redis/Upstash). See PWR-8 for how far the current in-memory limiter plus database counts gets us.

## 4. Users and scenarios

- *As a user who forgot my password*, I want a **Forgot password?** link on the login page, so that I can ask for a reset link by email.
- *As that user*, I want the link to open a page where I set a new password, so that I can sign in again straight away.
- *As a user whose old password may have leaked*, I want a reset to sign out every other device, so that whoever had it loses access.
- *As an operator*, I want reset requests to be rate limited and not to reveal who has an account, so that the form can't be used to spam people or enumerate users.

## 5. Requirements

Prefix: `PWR` (password reset).

### PWR-1 — Email provider

Transactional email MUST be sent over **SMTP** through **Resend**, which has a permanent free tier. Connection details come only from environment variables, so nothing provider-specific is hard-coded.

Resend settings: `smtp.resend.com`, port 465, user `resend`, password = API key. Free tier at the time of writing: 3,000 emails/month, 100/day (UTC day), on a verified sending domain. There is no secondary provider.

Rationale:

- Resend accepts plain SMTP, so the app uses a generic SMTP client (Nodemailer) rather than a vendor SDK.
- Vercel serverless functions (Node.js runtime) can open outbound SMTP connections on 465/587; port 25 is not used.
- Gmail SMTP is rejected: app passwords need 2FA on a personal account, low and opaque limits, and poor deliverability from a shared IP when the From domain isn't Gmail.
- At 100/day, Resend covers this product comfortably: a reset is one email, and PWR-8 caps each address at a handful per hour.

The sending function MUST run in the **Node.js** runtime (not Edge), because Nodemailer needs TCP sockets.

When `SMTP_HOST` is unset, the app MUST NOT fail: in development it logs the email (recipient, subject and reset link) to the server console; in production (`VERCEL_ENV=production`) it logs an error without the link and the request still returns the generic response (PWR-3).

**Acceptance criteria**

- [ ] Given `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `EMAIL_FROM` set to Resend values, when a reset is requested for an existing user, then the email arrives from `EMAIL_FROM`.
- [ ] Given `SMTP_HOST` unset locally, when a reset is requested, then the reset link is printed to the server log and no error is shown.
- [ ] Given `SMTP_HOST` unset in production, then an error is logged, no link is logged, and the user still sees the generic confirmation.
- [ ] No SMTP credential appears in any client bundle or API response (INV-8).

### PWR-2 — Request a reset

The login page MUST show a **Forgot password?** link to `/forgot-password`. That page has one email field and a **Send reset link** button.

On submit, if the (lowercased, trimmed) email belongs to a user, the app MUST create a reset token (PWR-4) and send the reset email (PWR-5). If it does not, the app does nothing else.

**Acceptance criteria**

- [ ] Given a signed-out user on `/login`, then a **Forgot password?** link is visible and opens `/forgot-password`.
- [ ] Given a registered email in any letter case, when submitted, then one `PasswordResetToken` row is created for that user and one email is sent.
- [ ] Given an unregistered email, when submitted, then no row is created and no email is sent.
- [ ] Given a signed-in user, when they open `/forgot-password` or `/reset-password`, then they are redirected to `/dashboard` (same rule as `/login`).

### PWR-3 — No account enumeration

The response to a reset request MUST be identical whether or not the email has an account, whether the request was rate limited per email, and whether sending succeeded: the page shows *"If an account exists for that email, we've sent a link to reset your password. It expires in 60 minutes."*

The response time SHOULD NOT reveal it either: the email is sent **after** the response (Next.js `after()`), so a slow SMTP handshake doesn't distinguish real accounts.

The only distinguishable response is the per-IP limit (PWR-8), which says "Too many requests. Try again later." and reveals nothing about any account.

**Acceptance criteria**

- [ ] Given a registered and an unregistered email, when each is submitted, then the visible message and HTTP status are the same.
- [ ] Given a registered email that has hit its per-email limit, then the response is still the generic message (and no email is sent).
- [ ] Given SMTP is down, then the response is still the generic message, and the failure is logged server-side.

### PWR-4 — Reset tokens

A reset token MUST be:

- generated with `crypto.randomBytes(32)` and encoded base64url (43 chars, 256 bits);
- stored **only as a SHA-256 hash** (`tokenHash`), never in plaintext; the plaintext exists only in the email link;
- valid for **60 minutes** from creation (`expiresAt`);
- **single-use**: consumed atomically (`usedAt` set in the same transaction that changes the password);
- bound to one user (`userId`, cascade-deleted with the user).

Creating a new token MUST NOT invalidate earlier unused ones (so two emails in quick succession both work until expiry), but a successful reset MUST invalidate **all** of that user's outstanding tokens.

Expired and used tokens MAY be deleted lazily: whenever a token is created, delete that user's rows that are used or expired more than 24 hours ago. No cron job is needed.

**Acceptance criteria**

- [ ] Given a token is created, then the database holds its SHA-256 hash, not the token, and `expiresAt` is 60 minutes ahead.
- [ ] Given a token older than 60 minutes, when it is used, then the reset fails with "This link has expired" and the password is unchanged.
- [ ] Given a token already used, when it is used again, then the reset fails with "This link has already been used".
- [ ] Given two valid tokens for the same user, when one is used, then the other no longer works.
- [ ] Given two concurrent submissions of the same token, then exactly one succeeds.

### PWR-5 — Reset email

The email MUST:

- be sent from the **domain in `AUTH_URL`** (the hostname of `resolveAuthUrl()`), verified in Resend (SPF and DKIM). The sender is `EMAIL_FROM` when set; otherwise it defaults to `Prospect Ninja <no-reply@{AUTH_URL hostname}>`. If `EMAIL_FROM` is set to a different domain, the app MUST log a warning at startup;
- have subject **Reset your Prospect Ninja password**;
- contain the link `{AUTH_URL}/reset-password?token={token}`, built from `resolveAuthUrl()` (never from the request `Host` header, so a forged header can't redirect the link to another site);
- say the link expires in 60 minutes, works once, and can be ignored if the user didn't ask for it;
- have both a plain-text and a simple HTML part, with no images, tracking pixels or click tracking (turn click tracking off in the provider, since rewritten links leak the token to the provider's redirector).

The email address used MUST be the one stored on the user, not the one typed (they differ only in case).

**Acceptance criteria**

- [ ] Given a reset request on the production deployment, then the link in the email points to the production origin, even if the request had a different `Host` header.
- [ ] The email has text and HTML parts, the 60-minute note, and the "ignore this" note.
- [ ] The link in the received email is the raw app URL, not a provider tracking redirect.

### PWR-6 — Set a new password

`/reset-password?token=…` MUST show a form with **New password** and **Confirm password** fields. The page MUST check the token on load and, if it is unknown, expired or used, show the matching error and a link back to `/forgot-password` instead of the form.

On submit, the new password MUST follow the registration rules (AUTH-1: 8–72 characters) and both fields must match. In **one transaction**, the app MUST:

1. re-check the token is unused and unexpired, and mark it used;
2. set `passwordHash` to `bcrypt.hash(password, 12)`;
3. increment `User.sessionVersion` (PWR-7);
4. mark all other unused tokens for the user as used.

Then it redirects to `/login?reset=1`, where the login page shows *"Your password has been changed. Sign in with your new password."* The user is **not** signed in automatically.

The token MUST be sent in the POST body, not kept in a URL on the success redirect. The reset page SHOULD set `Referrer-Policy: no-referrer` so the token in its URL isn't leaked to any external resource.

**Acceptance criteria**

- [ ] Given a valid token and a valid matching password, when submitted, then the user can sign in with the new password and not the old one.
- [ ] Given a password under 8 or over 72 characters, or mismatched fields, then a field error shows and the token stays usable.
- [ ] Given an invalid, expired or used token in the URL, then the page shows an error and a link to request a new one, and no form.
- [ ] After a successful reset, the browser lands on `/login` with the success message.

### PWR-7 — Sign out other sessions

Sessions are stateless JWTs (7-day `maxAge`), so they can't be deleted. Instead:

- `User` gains `sessionVersion Int @default(0)`.
- `authorize()` returns it, and the `jwt` callback copies it into the token at sign-in (`token.sv`); the `session` callback exposes it.
- `getSessionContext()` already loads the real user from the database on every request; it MUST also select `sessionVersion` and treat a mismatch exactly like a deleted user (`realUser = null`), so `requireUser()` sends the browser to `/api/auth/logout` and API routes get 401.
- Tokens issued before this change have no `sv`; they MUST be treated as version `0` so existing users are not signed out on deploy.

If the database is unavailable, the current fallback (trust the JWT) stays; this check is skipped like the others.

**Acceptance criteria**

- [ ] Given a user signed in on two browsers, when they reset their password, then the next page load on either browser goes to `/login`.
- [ ] Given a session created before this change ships, then it keeps working until a reset.
- [ ] Given an admin impersonating a user who then resets their password, then impersonation continues (the admin's own `sessionVersion` is what's checked; spec 002 is unaffected).

### PWR-8 — Rate limiting

Requests MUST be limited at two levels:

| Key | Limit | Store | On limit |
| --- | --- | --- | --- |
| Per IP (`pwreset:ip:{ip}`) | 10 requests / hour | `consumeRateLimit` (in-memory) | "Too many requests" (429 on the API) |
| Per user | 3 tokens / hour | Database: count of `PasswordResetToken` rows for the user created in the last hour | Generic response, no token, no email (PWR-3) |
| Reset submits per IP (`pwreset-submit:ip:{ip}`) | 20 / hour | `consumeRateLimit` | "Too many attempts" |

Why the per-user limit uses the database: `consumeRateLimit` keeps buckets in memory per serverless instance, so on Vercel the real limit is "N per warm instance", and a cold start resets it. That is acceptable as a coarse IP shield, matching login and registration today (AUTH-2), but the per-user cap is what protects a victim's inbox and the 100/day provider quota, so it must hold across instances. The token table already records every request, so counting rows costs one indexed query and no new infrastructure.

The IP is the first entry of `x-forwarded-for` (Vercel sets it), falling back to `"local"`.

Login's existing limit (8 per email per 15 minutes) is unchanged. A successful reset SHOULD clear the in-memory `login:{email}` bucket in the instance that handled it.

**Acceptance criteria**

- [ ] Given 3 requests for one email within an hour, when a 4th is made, then no token is created, no email is sent, and the generic message is shown.
- [ ] Given 11 requests from one IP within an hour on one instance, then the 11th gets "Too many requests".
- [ ] Given the provider returns its quota error (Resend 429 `daily_quota_exceeded`), then it is logged and the user still sees the generic message.

## 6. Invariants touched

- **INV-8 Secrets stay server-side.** SMTP credentials are read only in `src/lib/email.ts` (server-only). Holds.
- **INV-1 Ownership.** Unaffected; tokens are looked up by hash, and only change the password of their own `userId`.
- **AUTH-4** (stale sessions) is extended: a `sessionVersion` mismatch is handled the same way as a deleted user.
- **AUTH-5 / spec 002.** Impersonation keeps working; see PWR-7.

## 7. Design

### Data model

Migration `0014_password_reset`:

```prisma
model User {
  // …existing fields
  sessionVersion      Int                  @default(0)
  passwordResetTokens PasswordResetToken[]
}

model PasswordResetToken {
  id        String    @id @default(cuid())
  userId    String
  user      User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  tokenHash String    @unique
  expiresAt DateTime
  usedAt    DateTime?
  createdAt DateTime  @default(now())
  ip        String?

  @@index([userId, createdAt])
}
```

The consume step uses a conditional update so concurrent submits can't both win:

```ts
const { count } = await tx.passwordResetToken.updateMany({
  where: { tokenHash, usedAt: null, expiresAt: { gt: new Date() } },
  data: { usedAt: new Date() },
});
if (count !== 1) throw new ResetTokenError("invalid_or_expired");
```

(Under PgBouncer transaction pooling this is safe: it's a single interactive transaction, as used elsewhere.)

### API

Server actions drive the pages; matching JSON routes exist for API parity with `/api/v1/register`. Both are public (added to `publicApiExact` in `auth.config.ts`).

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| POST | `/api/v1/password-reset/request` | `{ email }` | `202 { ok: true }` always | 400 malformed body, 429 per-IP limit |
| POST | `/api/v1/password-reset/confirm` | `{ token, password }` | `200 { ok: true }` | 400 `invalid_token` / `expired_token` / `used_token` / validation, 429 |

### Modules and UI

- `src/lib/email.ts` (new, `import "server-only"`): `sendEmail({ to, subject, text, html })` over Nodemailer, configured from env; dev console fallback (PWR-1). Transport created lazily, one per invocation; no pooling (serverless).
- `src/modules/auth/passwordReset.ts` (new): `requestPasswordReset(email, ip)`, `checkResetToken(token)`, `resetPassword(token, password)`, plus the email template.
- `src/app/actions/auth.ts`: `forgotPasswordAction`, `resetPasswordAction`.
- `src/app/(main)/(auth)/forgot-password/page.tsx`, `reset-password/page.tsx`, with `ForgotPasswordForm` and `ResetPasswordForm` components reusing `AuthForm.module.css`, `Card`, `Field`, `Button`.
- `LoginForm.tsx`: **Forgot password?** link; success notice when `?reset=1`.
- `auth.ts` / `auth.config.ts` / `src/types/next-auth.d.ts`: carry `sessionVersion` into the JWT (PWR-7).
- `src/lib/session.ts`: compare `sessionVersion`.
- `middleware.ts` matcher: add `/forgot-password` and `/reset-password` so signed-in users are redirected away.
- New dependency: `nodemailer` (+ `@types/nodemailer`).

### Environment

Added to `.env.example` and the README:

```
# Transactional email (password reset). Leave SMTP_HOST empty to log emails to the console.
# Resend (free: 3,000/month, 100/day): host smtp.resend.com, port 465, user "resend", pass = API key.
SMTP_HOST=""
SMTP_PORT="465"
SMTP_USER=""
SMTP_PASS=""
# Optional. Defaults to "Prospect Ninja <no-reply@{AUTH_URL hostname}>". That domain must be verified in Resend.
EMAIL_FROM=""
```

`SMTP_PORT=465` means implicit TLS (`secure: true`); any other port uses STARTTLS (`requireTLS: true`).

### Background jobs

None. The email is sent in `after()` within the same function invocation. No Inngest event, no cron. Token cleanup is lazy (PWR-4).

### External providers

- **Resend.** Needs the `AUTH_URL` domain verified (add the DNS records Resend shows, SPF + DKIM; DMARC recommended). Without one, Resend only delivers to the account owner's own address, which is fine for a first test. Turn off click tracking on the domain. On quota exhaustion the SMTP send fails; log it, don't retry.
- **Failure handling.** A send failure is logged with the user ID (not the email address or link) and never surfaces to the user (PWR-3). No retries: the user can request again.
- **Demo mode.** With no `SMTP_HOST`, the link is logged in development (PWR-1), so the whole flow is testable locally with no account.

## 8. Tasks

- [x] Migration `0014_password_reset` (`PasswordResetToken`, `User.sessionVersion`)
- [x] `src/lib/email.ts` with Nodemailer and console fallback
- [x] `src/modules/auth/passwordReset.ts` (tokens, rate limits, email template)
- [x] `sessionVersion` in `authorize`, JWT/session callbacks, `getSessionContext`
- [x] Server actions and `/api/v1/password-reset/*` routes; public in `auth.config.ts`
- [x] `/forgot-password` and `/reset-password` pages; login link and success notice; middleware matcher
- [x] `scripts/test-password-reset.ts` covering PWR-2 to PWR-8 against the local DB with the console transport
- [ ] Manual check on a Vercel preview with real Resend credentials
- [x] Update `.env.example`, README, and `product.md` (AUTH-6…, data model, API surface)

## 9. Open questions

- **Sending domain on `*.vercel.app`.** Decided: mail is sent from the domain in `AUTH_URL`. If production `AUTH_URL` is a `*.vercel.app` address (as in `.env.example`), Resend can't verify it, because only Vercel controls that DNS. Production then needs a custom domain on the Vercel project, with `AUTH_URL` pointing to it, before reset emails reach anyone other than the Resend account owner.
- **Registration rate limit gap (found while writing this).** `/api/v1/register` limits 10/IP/hour, but the `registerAction` server action used by the register page has no limit at all. Out of scope here, but the new server actions in this spec must call the limiter themselves rather than rely on the API route.

## 10. Changelog

- 2026-12-13 — Draft created.
- 2026-12-13 — Decided: sending domain is the domain in `AUTH_URL`.
- 2026-12-13 — Decided: Resend only (no Brevo fallback); reset links expire after 60 minutes.
- 2026-12-14 — Implemented. `npm run test:password-reset` covers PWR-1 to PWR-8 at the module level (runs under `tsx --conditions=react-server` because `src/lib/email.ts` imports `server-only`). Manual check on a Vercel preview with real Resend credentials is still open.
