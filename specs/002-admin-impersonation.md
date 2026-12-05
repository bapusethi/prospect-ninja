# 002 — Admin impersonation

- **Status:** Draft
- **Owner:**
- **Created:** 2026-12-05
- **Related:** product.md §3 (INV-1, INV-7, INV-10), §4.1 (AUTH-3, AUTH-4), §4.6 (SEND-3, SEND-5, SEND-9, SEND-10), §4.7 (LINK), §4.11 (LOUT-4); README `ADMIN_EMAILS`

## 1. Problem

When a user reports a problem ("my drafts are empty", "discovery added nobody", "the inbox shows the wrong status"), an admin can only look at raw rows in `/admin` (next-admin). They can't see what the user sees: the pages, filters, badges, quota and error banners the app builds from those rows. Reproducing a bug means guessing at the user's data, or asking the user for screenshots.

Admins need to view the app **as a specific user**, safely: without being able to send LinkedIn messages from that user's account, without consuming the user's limits, and with a record of who looked at whose account, when and why.

## 2. Goals

- An admin (in `ADMIN_EMAILS`) can start a session that shows the app exactly as a chosen user sees it.
- Every impersonation is time-boxed, has a stated reason, and is recorded in an audit log.
- While impersonating, it is impossible to miss that you are impersonating, and one click ends it.
- Nothing leaves the app on the user's behalf: no LinkedIn sends, replies, approvals or account linking.

## 3. Non-goals

- Roles or permissions beyond `ADMIN_EMAILS` (no "support" role, no per-admin scopes).
- Letting non-admin users share access with each other (teams, delegated access).
- Logging in as a user with their password, or resetting passwords.
- A user-facing log of impersonation sessions (see Q2).
- Impersonating from the API with a bearer token. Impersonation is browser-only.

## 4. Users and scenarios

- *As an admin*, I want to pick a user, give a reason, and see their dashboard, drafts, inbox and leads as they do, so that I can reproduce their bug.
- *As an admin*, I want a permanent banner saying who I'm viewing as and a **Stop** button, so that I never mistake their account for mine.
- *As an admin*, I want any LinkedIn-facing or approval action to be refused while impersonating, so that I can't send something in the user's name by accident.
- *As the product owner*, I want a log of every impersonation (who, whom, why, when, how long, what they changed), so that access to user data is accountable.
- *As a user*, I want my daily approval count and LinkedIn account to be untouched by support.

## 5. Requirements

Prefix: `IMP` (impersonation).

### IMP-1 — Who may impersonate whom

Only a signed-in user whose **database** email is in `ADMIN_EMAILS` (the existing `isAdminEmail` check) MAY start impersonation. The check MUST run against the real (admin) user, never the impersonated one.

An admin MUST NOT be able to impersonate:

- themselves;
- another admin (any user whose email is in `ADMIN_EMAILS`), see Q1;
- a user that doesn't exist.

Nested impersonation is not allowed: an admin who is already impersonating MUST stop first.

**Acceptance criteria**

- [ ] Given a non-admin, when they call the start endpoint, then they get 404 (same as `/api/admin` today) and no session is created.
- [ ] Given an admin, when they target themselves, another admin, or an unknown user ID, then they get 400 with a clear error and no session is created.
- [ ] Given an admin already impersonating user A, when they try to start on user B, then they get 409 `impersonation_active`.

### IMP-2 — Starting requires a reason

Starting MUST take a target user and a free-text **reason** of 10–500 characters (e.g. a ticket link or a short description). The reason is stored with the session.

**Acceptance criteria**

- [ ] Given a reason shorter than 10 characters, when the admin starts, then they get 400 and no session is created.
- [ ] Given a valid request, then an `ImpersonationSession` row is stored with admin, target, reason, start time, expiry, IP and user agent.

### IMP-3 — Acting as the user

While impersonating, every page under the app shell and every `/api/v1/*` route MUST resolve the **effective user** to the target. Every read is scoped to the target exactly as if they were signed in (INV-1 applies to the target's data). The admin's own data is not visible.

`/admin` and `/api/admin/*` keep using the **real** user, so the admin stays an admin there.

**Acceptance criteria**

- [ ] Given an admin impersonating user B, when they open `/dashboard`, `/drafts`, `/inbox`, `/leads` and `/targeting`, then they see B's data and counts, and none of their own.
- [ ] Given the same, when they call `GET /api/v1/campaigns`, then the response holds B's campaigns only.
- [ ] Given the same, `/admin` still loads (the real user is checked).

### IMP-4 — Blocked actions

While impersonating, these actions MUST be refused with **403** `{ error, code: "impersonation_blocked" }` before any service is called and before any external provider is contacted:

| Action | Route | Why |
| --- | --- | --- |
| Approve a campaign message | `POST /messages/:id/approve` | Only the author approves (G3); uses the user's daily cap (INV-10) |
| Approve & send in bulk | `POST /messages/approve-all` | Same, and sends to LinkedIn |
| Send / retry a message | `POST /messages/:id/send` | Sends from the user's LinkedIn account |
| Mark a message as sent | `POST /messages/:id/mark-sent` | Asserts the user sent it |
| Reply in the inbox | `POST /inbox/:eventId/reply` | Sends from the user's LinkedIn account |
| Approve lead outreach | `POST /lead-outreach/:id/approve` | Only the author approves |
| Mark lead outreach sent / replied | `POST /lead-outreach/:id/{mark-sent,mark-replied}` | Asserts things the user did |
| Link, relink or disconnect LinkedIn | `POST /integrations`, `POST /integrations/unipile/link`, `GET /integrations/unipile/callback`, `DELETE /integrations/unipile` | Changes the user's connected account |
| Export leads | `GET /leads/export` | Moves the user's data out of the app (see Q4) |

All other actions (create/edit/delete campaigns and leads, discover, generate, edit and reject drafts, set inbox status, import leads) are **allowed** and audited (IMP-6). The list lives in one place in code (IMP-8 design) so it can be reviewed.

In the UI, the buttons for blocked actions SHOULD be disabled with the tooltip *"Not available while viewing as another user."* The server enforces the block regardless of the UI.

**Acceptance criteria**

- [ ] Given an admin impersonating B, when they call each route in the table, then each returns 403 `impersonation_blocked`, nothing changes in the database, and no Unipile / HeyReach call is made.
- [ ] Given the same, B's `ApprovalUsage` for today is unchanged.
- [ ] Given the same, when they edit a draft or create a lead, then it succeeds and is audited per IMP-6.
- [ ] On `/drafts`, `/prospects/:id/message`, `/inbox`, `/outreach` and `/settings`, the blocked buttons are disabled with the tooltip.

### IMP-5 — Visible and easy to stop

While impersonating, every app page MUST show a fixed banner above the nav:

> *Viewing as **Jane Doe** (jane@example.com) · Ends in 42 min · **Stop impersonating***

It MUST use a colour distinct from all other banners. **Stop impersonating** ends the session (IMP-7) and returns the admin to `/admin`. The browser tab title SHOULD be prefixed with `[As jane@example.com]`.

**Acceptance criteria**

- [ ] Given an active impersonation, every page under the app layout shows the banner with the target's name, email and time left.
- [ ] Clicking **Stop impersonating** ends the session and lands on `/admin`, and the next page shows the admin's own data.

### IMP-6 — Audit

Every impersonation MUST be recorded in `ImpersonationSession`: admin, target, reason, start, expiry, end, end reason (`stopped | expired | logout | admin_revoked | target_deleted`), IP and user agent.

Every write made while impersonating MUST be attributable to the admin:

- `MessageAuditEvent` and `LeadOutreachEvent` rows written while impersonating MUST set a new nullable `impersonationSessionId`. `actorUserId` stays the effective user, so existing per-user history is unchanged.
- Writes with no audit table today (campaigns, leads, inbox status, imports) MUST be recorded as an `ImpersonationAction` row: session, HTTP method, route path, resource ID if any, status code, time. Request bodies are not stored.

Audit rows MUST NOT be deletable from the app UI. `ImpersonationSession` and `ImpersonationAction` are read-only in next-admin.

**Acceptance criteria**

- [ ] Given a full start → edit draft → create lead → stop flow, then one session row exists with `endReason = stopped`, the draft's `edited` audit event has the session ID, and an `ImpersonationAction` row exists for the lead create.
- [ ] Given blocked attempts (IMP-4), each is also recorded as an `ImpersonationAction` with status 403.
- [ ] In `/admin`, both tables can be listed and filtered but not edited or deleted.

### IMP-7 — Ending

A session MUST end when any of these happens, whichever is first:

| Trigger | `endReason` |
| --- | --- |
| Admin clicks **Stop impersonating** or calls the stop endpoint | `stopped` |
| 60 minutes after start (`IMPERSONATION_MAX_MINUTES = 60`, not extendable; start a new one) | `expired` |
| Admin logs out | `logout` |
| Admin's email is no longer in `ADMIN_EMAILS` (checked on every request) | `admin_revoked` |
| Target user is deleted | `target_deleted` |

Once ended, the next request MUST resolve the effective user back to the admin, clear the impersonation cookie, and (for pages) show a one-time notice *"Impersonation of jane@example.com ended."*

An expired or revoked session that is never explicitly stopped MUST still be treated as ended; `endedAt` is filled in lazily on the next request that sees it.

**Acceptance criteria**

- [ ] Given a session started 61 minutes ago, when the admin loads a page, then they see their own data, the cookie is cleared, and the row has `endReason = expired`.
- [ ] Given the admin is removed from `ADMIN_EMAILS` mid-session, then the next request acts as the admin, and the row has `endReason = admin_revoked`.
- [ ] Given the admin logs out while impersonating, then the row has `endReason = logout`.

### IMP-8 — Session binding and fail-closed

Impersonation is bound to the admin's **browser session**, not to their account: starting in one browser MUST NOT impersonate in another browser where the admin is signed in.

The effective user MUST only be the target when **all** of these hold on the request:

1. The Auth.js session is valid and its user exists.
2. That real user is an admin (IMP-1).
3. The impersonation cookie names an `ImpersonationSession` whose `adminId` is the real user, that has not ended, and has not expired.
4. The target user still exists.

If any check fails, the request acts as the real user and the session is ended where applicable (IMP-7). If the database can't be reached while an impersonation cookie is present, the request MUST fail with 503 rather than guess (today `getApiUser` falls back to the JWT when the DB is down; that fallback MUST NOT apply to impersonation).

Client-side calls to Auth.js `update()` MUST NOT be able to start or change impersonation.

**Acceptance criteria**

- [ ] Given a forged or copied impersonation cookie used with a different (non-admin or other admin) session, then the request acts as the real user and impersonates nobody.
- [ ] Given an admin signed in on two browsers, when they start impersonating in one, then the other still shows the admin's own data.
- [ ] Given a cookie for a session that was stopped, then it is ignored.

### IMP-9 — Start UI

`/admin/impersonate` MUST show a user search (email or name, case-insensitive, 20 results), the reason field, and a **Start** button. Admin users are listed but disabled (IMP-1). The User list in `/admin` SHOULD have an **Impersonate** action per row that opens this page with the user preselected.

After starting, the admin lands on `/dashboard` as the target.

**Acceptance criteria**

- [ ] Given an admin on `/admin/impersonate`, when they search "jane", pick Jane, type a reason and press Start, then they land on `/dashboard` with the banner (IMP-5).
- [ ] Given a non-admin, `/admin/impersonate` returns 404 (same as `/admin`).

## 6. Invariants touched

- **INV-1 Ownership** — amended. Reads and writes stay scoped to one *effective* user. The new exception is that an admin may become the effective user of another account through an audited impersonation session (this spec). Proposed wording for product.md: *"Every read and write is scoped to the effective user: the session user, or the user an admin is impersonating (spec 002)."*
- **New INV-11 Impersonation is audited and can't send.** Impersonation sessions are time-boxed (60 min), recorded with a reason, and can never approve, send, reply, mark as sent, or change the LinkedIn connection.
- **INV-2 / INV-3** hold: impersonation can't approve or send, so approvals are only ever made by the author.
- **INV-7** holds and is extended: audit events gain `impersonationSessionId`.
- **INV-10** holds: approvals are blocked, so the user's daily count can't change.
- **INV-8** holds: no secrets reach the client; the banner only shows the target's name and email.

## 7. Design

### Approach

Every page and `/api/v1` route already gets its user from `requireUser()` or `getApiUser()` in `src/lib/session.ts` (all routes except `/register`). Making those two return the **effective user** applies impersonation everywhere with no change to services, which keeps INV-1 scoping by `userId` as is.

The impersonation is stored server-side in `ImpersonationSession`. The browser only holds its ID in a separate httpOnly cookie, `pn_impersonation`. The Auth.js JWT is **not** changed. That keeps client `update()` out of the picture (IMP-8), binds impersonation to the browser, and lets one DB lookup verify it on each request.

### Data model

Migration `0012_impersonation`:

```prisma
model ImpersonationSession {
  id           String    @id @default(cuid())
  adminId      String
  admin        User      @relation("ImpersonationAdmin", fields: [adminId], references: [id])
  /// No FK cascade: the record must survive the target's deletion.
  targetUserId String
  targetEmail  String
  reason       String
  ip           String?
  userAgent    String?
  startedAt    DateTime  @default(now())
  expiresAt    DateTime
  endedAt      DateTime?
  /// stopped | expired | logout | admin_revoked | target_deleted
  endReason    String?

  actions ImpersonationAction[]

  @@index([adminId, endedAt])
  @@index([targetUserId])
}

model ImpersonationAction {
  id         String               @id @default(cuid())
  sessionId  String
  session    ImpersonationSession @relation(fields: [sessionId], references: [id])
  method     String
  path       String
  resourceId String?
  status     Int
  createdAt  DateTime             @default(now())

  @@index([sessionId])
}
```

- `User` gains `impersonationsStarted ImpersonationSession[] @relation("ImpersonationAdmin")`. Deleting an admin who has sessions is blocked by the FK, which is intended (audit survives); see Q3.
- `MessageAuditEvent` and `LeadOutreachEvent` gain `impersonationSessionId String?` (no FK, indexed).

### Session resolution (`src/lib/session.ts`)

New `getSessionContext()`:

```ts
type SessionContext = {
  realUser: { id; email; name } | null;
  user: { id; email; name } | null;   // effective user
  impersonation: { id; targetEmail; targetName; expiresAt } | null;
};
```

1. Read the Auth.js session and load the real user (existing code).
2. If no `pn_impersonation` cookie: `user = realUser`, done.
3. Load the session row by cookie ID. Check IMP-8 conditions 2–4 and expiry. On failure, end it (IMP-7) if still open, clear the cookie, and return the real user.
4. On DB unavailable with a cookie present: throw `ServiceUnavailableError` (503).

`requireUser()` and `getApiUser()` return `ctx.user` (signatures unchanged). `getAdminAccess()` in `src/lib/admin.ts` switches to `ctx.realUser`. Wrap in React `cache()` so a page render does the lookup once.

Cookies can only be cleared in route handlers / server actions, not in server components. In server components, a stale cookie is ignored (acts as the real user); the layout renders a tiny client component that calls `POST /api/admin/impersonation/clear` to drop it and show the notice.

### Blocking and action log (`src/modules/impersonation/`)

- `policy.ts`: the IMP-4 table as data — `BLOCKED_ROUTES: { method, pattern }[]` — plus `isBlocked(method, pathname)`.
- `guard.ts`: `withImpersonationGuard(handler)`, wrapped around **every** `/api/v1` route handler. When impersonating it: returns 403 for blocked routes; otherwise runs the handler and, for non-GET methods, writes an `ImpersonationAction` with the response status. Blocked attempts are logged too.
- `service.ts`: `startImpersonation(adminId, targetUserId, reason, meta)`, `stopImpersonation(sessionId, reason)`, `getActiveImpersonation(cookieId, realUserId)`, `listUsersForImpersonation(query)`.
- `ImpersonationBlockedError` mapped to 403 in `fromUnknownError` (`src/lib/http.ts`), so services can also refuse as defence in depth: `approveMessage`, `sendMessage`, `markMessageSent`, the inbox reply and lead-outreach approve/mark functions take an optional `ctx` and throw when `ctx.impersonationId` is set.
- Audit writers in `outreach/service.ts` and `lead-outreach/service.ts` take the session ID from context and set `impersonationSessionId`.

A test (IMP-4) iterates `BLOCKED_ROUTES` and a check script asserts every file under `src/app/api/v1/**/route.ts` exports only guarded handlers, so a new route can't skip the guard.

### API

Under `/api/admin/impersonation` (a static segment, so it takes precedence over the next-admin catch-all). All check the **real** user is an admin (IMP-1), else 404; unauthenticated → 401.

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| GET | `/api/admin/impersonation/users?q=` | — | `{ users: [{ id, email, name, isAdmin }] }` (max 20) | 401, 404 |
| POST | `/api/admin/impersonation` | `{ userId, reason }` | `{ id, targetEmail, expiresAt }` + sets `pn_impersonation` (httpOnly, Secure, SameSite=Lax, Path=/, Max-Age 3600) | 400 invalid target / reason, 409 `impersonation_active` |
| DELETE | `/api/admin/impersonation` | — | `{ ended: true }` + clears cookie | 401, 404 |
| POST | `/api/admin/impersonation/clear` | — | `{ ended: boolean, targetEmail? }`, clears a stale cookie | — |
| any blocked `/api/v1` route | | | | **403** `{ error, code: "impersonation_blocked" }` |

`POST` and `DELETE` MUST check the `Origin` header matches the app origin (CSRF), in addition to SameSite.

`/api/auth/logout` ends the active session with `endReason = logout` and clears `pn_impersonation` (add it to `SESSION_COOKIES`).

### Modules and UI

- **`src/lib/session.ts`**: `getSessionContext`, effective user in `requireUser` / `getApiUser`.
- **`src/lib/admin.ts`**: use the real user.
- **`src/modules/impersonation/*`**: as above.
- **`src/app/(main)/(app)/layout.tsx`**: pass `impersonation` to `AppNav`; render `ImpersonationBanner` (new, `src/components/ImpersonationBanner.tsx` + CSS module) and the stale-cookie clearer. Pass an `impersonating` flag to pages that have blocked buttons.
- **`DraftQueue.tsx`, `MessageReview.tsx`, `InboxReplyActions.tsx`, `LeadOutreachReview.tsx`, `ConnectLinkedInPanel.tsx`, `SettingsPanel.tsx`, `LeadImportExport.tsx`**: disable blocked buttons with the tooltip.
- **New page** `src/app/(admin)/admin/impersonate/page.tsx` (search, reason, start).
- **`nextAdminOptions.tsx`**: add an **Impersonate** row action on `User` linking to `/admin/impersonate?userId=…`; make `ImpersonationSession` and `ImpersonationAction` list/show only.

### Background jobs

None added. Jobs triggered during impersonation (manual discovery → `prospect/draft.requested`) run for the target user as they do today. A stale-session sweep is not needed: sessions end lazily (IMP-7).

### External providers

No new calls. IMP-4 guarantees Unipile and HeyReach are never called on a blocked route. Discovery (RocketReach) and AI generation are allowed and bill the same as if the user ran them (see Q5).

## 8. Tasks

- [ ] Migration `0012_impersonation`: `ImpersonationSession`, `ImpersonationAction`, `impersonationSessionId` on both audit tables.
- [ ] `src/modules/impersonation/{service,policy,guard}.ts`. (IMP-1, IMP-2, IMP-4, IMP-6, IMP-7)
- [ ] `getSessionContext` and effective-user resolution in `src/lib/session.ts`; `getAdminAccess` on the real user. (IMP-3, IMP-8)
- [ ] Wrap every `/api/v1` handler in `withImpersonationGuard`; defence-in-depth checks in the send/approve services; 403 mapping in `fromUnknownError`. (IMP-4)
- [ ] Audit writers set `impersonationSessionId`. (IMP-6)
- [ ] `/api/admin/impersonation` routes, Origin check; logout ends the session. (IMP-2, IMP-7)
- [ ] `/admin/impersonate` page and next-admin row action. (IMP-9)
- [ ] `ImpersonationBanner`, stale-cookie clearer, disabled buttons. (IMP-4, IMP-5)
- [ ] `scripts/test-impersonation.ts` + `npm run test:impersonation`, demo providers only. Covers:
  - IMP-1: non-admin, self, other admin, unknown user, nested.
  - IMP-2: reason length; row fields.
  - IMP-3: effective user resolution returns the target's campaigns, leads and drafts.
  - IMP-4: every `BLOCKED_ROUTES` entry returns 403 with no DB change; `ApprovalUsage` unchanged; allowed writes succeed.
  - IMP-6: audit columns and action rows, including 403s.
  - IMP-7: expiry, revoked admin, deleted target, logout.
  - IMP-8: cookie with the wrong admin, stopped session, DB-down → 503.
  - Route coverage: every `/api/v1` route file is guarded.
- [ ] Manual browser check: start from `/admin`, banner on every page, disabled buttons, Stop, two-browser binding.
- [ ] Re-run `test:foundation`, `test:messages`, `test:lead-outreach`, `test:approval-limit` (session helpers changed).
- [ ] Fold back: amend INV-1, add INV-11 and an `AUTH-5` (impersonation) to `product.md`, add the routes to §5 and the tables to §6, README note under `ADMIN_EMAILS`, set this spec to `Implemented`.

## 9. Open questions

Each has a proposed answer, which the requirements above already follow.

- **Q1. Can an admin impersonate another admin?** Proposed: no. It would let one admin act with another's identity in `/admin`-adjacent flows and muddles the audit trail.
- **Q2. Should the user be told they were impersonated?** Proposed: not in v1. Revisit if the product gets external customers with privacy terms; the data to show it (`ImpersonationSession` by `targetUserId`) is already stored.
- **Q3. What happens to sessions when an admin's account is deleted?** Proposed: the FK blocks deleting a user who has started impersonation sessions; remove them from `ADMIN_EMAILS` instead. Alternative: `onDelete: SetNull` with `adminEmail` copied onto the row.
- **Q4. Should lead export be blocked?** Proposed: yes. Admins can already read the rows in `/admin`; a one-click CSV of a user's leads is a bigger data-exfiltration risk than it is a support need.
- **Q5. Discovery and AI generation cost money (RocketReach credits, AI tokens). Allow while impersonating?** Proposed: yes, because reproducing "discovery found nobody" needs them. They still use the campaign's daily discover quota (INV-5).
- **Q6. Is 60 minutes the right cap?** Proposed: yes, as a constant. Make it an env var only if support asks.
- **Q7. Read-only mode instead of a block-list?** Proposed: no for v1, because support often needs to edit a campaign or regenerate a draft to reproduce an issue. If the block-list proves hard to maintain, switch to "all non-GET blocked except an allow-list".

## 10. Changelog

- 2026-12-05 — Draft created.
