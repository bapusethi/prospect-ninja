# 002 — Admin impersonation

- **Status:** Implemented
- **Owner:**
- **Created:** 2026-12-05
- **Related:** product.md §3 (INV-1, INV-2, INV-3, INV-10), §4.1 (AUTH-3, AUTH-4); README `ADMIN_EMAILS`

## 1. Problem

When a user reports a problem ("my drafts are empty", "discovery added nobody", "the inbox shows the wrong status"), an admin can only look at raw rows in `/admin` (next-admin). They can't see what the user sees: the pages, filters, badges, quota and error banners the app builds from those rows. Understanding how a user is actually using the app, or reproducing a bug, means guessing or asking for screenshots.

## 2. Goals

- A responsible admin (in `ADMIN_EMAILS`) can view and use the app **exactly as a chosen user does**, with no restrictions.
- Starting is one click from the user's page in `/admin`.
- While impersonating, a banner makes it impossible to miss, and one click stops it.
- Keep it simple: no new tables, no logs, no time limit.

## 3. Non-goals

- Restricting what an admin can do while impersonating. They can do everything the user can, including approving and sending.
- Logging or auditing impersonation sessions or the actions taken during them.
- Requiring a reason, or notifying the user.
- Roles or permissions beyond `ADMIN_EMAILS`.
- Impersonating through the API with a bearer token. Impersonation is browser-only.

## 4. Users and scenarios

- *As an admin*, I want an **Impersonate** button on a user's page in `/admin`, so that I can see their dashboard, drafts, inbox and leads as they do.
- *As an admin*, I want to act in the app as that user, so that I can reproduce their problem step by step.
- *As an admin*, I want a permanent banner saying who I'm viewing as, with a **Stop impersonating** button, so that I never mistake their account for mine.

## 5. Requirements

Prefix: `IMP` (impersonation).

### IMP-1 — Who may impersonate whom

Only a signed-in user whose **database** email is in `ADMIN_EMAILS` (the existing `isAdminEmail` check in `src/lib/admin.ts`) MAY impersonate. The check MUST run against the real (admin) user, never the impersonated one.

An admin MUST NOT be able to impersonate:

- themselves;
- another admin (any user whose email is in `ADMIN_EMAILS`);
- a user that doesn't exist.

An admin who is already impersonating MUST stop before impersonating someone else.

**Acceptance criteria**

- [x] Given a non-admin, when they call the start endpoint, then they get 404 (same as `/api/admin` today) and nothing changes.
- [x] Given an admin, when they target themselves, another admin, or an unknown user ID, then they get 400 with a clear error and nothing changes.
- [x] Given an admin already impersonating user A, when they try to start on user B, then they get 409 `impersonation_active`.

### IMP-2 — Acting as the user

While impersonating, every page under the app shell and every `/api/v1/*` route MUST run as the **target user** (the "effective user"). The admin can do everything the user can: create, edit and delete campaigns and leads, discover, generate, edit, approve, reject and send messages, reply in the inbox, and link or unlink LinkedIn. The admin's own data is not visible.

Everything behaves as if the user did it:

- Approvals count against the **user's** daily approval limit (INV-10).
- Sends go out from the user's linked LinkedIn account.
- Audit events (`MessageAuditEvent`, `LeadOutreachEvent`) record the user as the actor.

`/admin` and `/api/admin/*` keep using the **real** user, so the admin stays an admin there.

**Acceptance criteria**

- [x] Given an admin impersonating user B, when they open `/dashboard`, `/drafts`, `/inbox`, `/leads` and `/targeting`, then they see B's data and counts, and none of their own.
- [x] Given the same, when they call `GET /api/v1/campaigns`, then the response holds B's campaigns only.
- [x] Given the same, when they approve a message, then it succeeds and B's `ApprovalUsage` for today goes up by 1.
- [x] Given the same, `/admin` still loads (the real user is checked).

### IMP-3 — Banner and Stop

While impersonating, every app page MUST show a fixed banner above the nav:

> *Viewing as **Jane Doe** (jane@example.com) · **Stop impersonating***

It MUST use a colour distinct from all other banners. **Stop impersonating** ends impersonation and returns the admin to `/admin`. The browser tab title SHOULD be prefixed with `[As jane@example.com]`.

**Acceptance criteria**

- [x] Given an active impersonation, every page under the app layout shows the banner with the target's name and email.
- [x] Clicking **Stop impersonating** lands on `/admin`, and the next app page shows the admin's own data with no banner.

### IMP-4 — Ending

Impersonation MUST end when any of these happens:

- the admin clicks **Stop impersonating** (or calls the stop endpoint);
- the admin logs out;
- the admin's email is no longer in `ADMIN_EMAILS` (checked on every request);
- the target user is deleted.

There is **no time limit**. The impersonation cookie is a browser-session cookie (no `Max-Age`), so it also goes away when the browser session ends.

**Acceptance criteria**

- [x] Given the admin logs out while impersonating, when they sign in again, then they see their own data with no banner.
- [x] Given the admin is removed from `ADMIN_EMAILS` mid-impersonation, then the next request acts as the admin (and `/admin` returns 404 as usual).
- [x] Given the target user is deleted, then the next request acts as the admin.

### IMP-5 — Binding and tamper-proofing

Impersonation is stored only in a separate httpOnly cookie, `pn_impersonation`, bound to the admin's **browser**. Starting in one browser MUST NOT impersonate in another browser where the admin is signed in.

The effective user MUST only be the target when **all** of these hold on the request:

1. The Auth.js session is valid and its user exists.
2. That real user is an admin (IMP-1).
3. The cookie's signature is valid, and the admin ID inside it is the real user.
4. The target user still exists.

If any check fails, the request acts as the real user. Client-side calls to Auth.js `update()` MUST NOT be able to start or change impersonation.

**Acceptance criteria**

- [x] Given a tampered cookie, or a cookie copied into a different user's session (non-admin or another admin), then the request acts as the real user.
- [x] Given an admin signed in on two browsers, when they start impersonating in one, then the other still shows the admin's own data.

### IMP-6 — Impersonate button on `/admin/user/{id}`

The next-admin user detail page `/admin/user/{id}` MUST show an **Impersonate** button, in a small card floating at the bottom right (so it never collides with next-admin's fixed sidebar and header). It MUST NOT be shown (or MUST be disabled with a short note) for the admin's own record and for other admins (IMP-1). Clicking it starts impersonation and takes the admin to `/dashboard` as that user.

There is no separate search page. Admins find the user in the existing `/admin` User list.

**Acceptance criteria**

- [x] Given an admin on `/admin/user/{id}` for a normal user, when they click **Impersonate**, then they land on `/dashboard` as that user with the banner (IMP-3).
- [x] Given an admin on their own record or another admin's record, then the button is not available.
- [x] Given a non-admin, `/admin/user/{id}` returns 404 (same as `/admin` today).

## 6. Invariants touched

- **INV-1 Ownership**: amended. Reads and writes stay scoped to one *effective* user. Proposed wording for product.md: *"Every read and write is scoped to the effective user: the session user, or the user an admin is impersonating (spec 002)."*
- **INV-2 / INV-3 / INV-10** hold, applied to the impersonated user: send still needs a matching approval, edits still clear it, and approvals still count against the user's daily cap. Trade-off, accepted by the product owner: approvals and sends made while impersonating look like the user's own.
- **INV-7** holds: audit events are still written, with the user as actor.
- **INV-8** holds: the banner only shows the target's name and email.

## 7. Design

### Approach

Every page and `/api/v1` route already gets its user from `requireUser()` or `getApiUser()` in `src/lib/session.ts` (all routes except `/register`). Making those two return the **effective user** applies impersonation everywhere, with no change to services or routes, and keeps INV-1 scoping by `userId` as it is.

The Auth.js JWT is **not** changed, so client `update()` can't affect impersonation (IMP-5).

### Data model

None. No migration.

### Cookie (`src/modules/impersonation/cookie.ts`)

- Value: `<adminId>.<targetUserId>.<hmac>`, where `hmac = HMAC-SHA256(AUTH_SECRET, "impersonate:" + adminId + "." + targetUserId)`.
- Reuse the sign/verify pattern from `src/modules/integrations/unipileAuth.ts` (`signState` / `verifyLinkState`: `createHmac` plus `timingSafeEqual`).
- Attributes: `httpOnly`, `Secure` in production, `SameSite=Lax`, `Path=/`, no `Max-Age` (browser-session cookie).
- Exports `signImpersonation(adminId, targetUserId)` and `readImpersonation(cookieValue) → { adminId, targetUserId } | null`.

### Session resolution (`src/lib/session.ts`)

New `getSessionContext()`, wrapped in React `cache()` so a page render resolves it once:

```ts
type SessionContext = {
  realUser: { id; email; name } | null;
  user: { id; email; name } | null;            // effective user
  impersonating: { id; email; name } | null;    // the target, when active
};
```

1. Read the Auth.js session and load the real user (existing code).
2. If there's no `pn_impersonation` cookie, `user = realUser`.
3. Otherwise verify the cookie (IMP-5): signature valid, `adminId === realUser.id`, `isAdminEmail(realUser.email)`, and the target exists and is not an admin. If all hold, `user = target`; if not, `user = realUser`.
4. If the database is unavailable, ignore impersonation and act as the real user (the existing JWT fallback).

`requireUser()` and `getApiUser()` return `ctx.user` (signatures unchanged). `getAdminAccess()` in `src/lib/admin.ts` switches to `ctx.realUser`.

Server components can't clear cookies, so an invalid cookie is just ignored there. The next start or stop, or logout, replaces or clears it.

### API

Under `/api/admin/impersonation`. This is a static segment, so it takes precedence over the next-admin catch-all. Both endpoints check that the **real** user is an admin (IMP-1); otherwise they return 404, and unauthenticated requests get 401.

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| POST | `/api/admin/impersonation` | `{ userId }` | `{ userId, email, name }` and sets `pn_impersonation` | 400 self / other admin / unknown user, 409 `impersonation_active` |
| DELETE | `/api/admin/impersonation` | — | `{ ended: true }` and clears the cookie | 401, 404 |

`/api/auth/logout`: add `pn_impersonation` to `SESSION_COOKIES`, so logout clears it.

### Modules and UI

- **`src/lib/session.ts`**: `getSessionContext`; `requireUser` and `getApiUser` return the effective user.
- **`src/lib/admin.ts`**: `getAdminAccess` uses the real user.
- **New `src/modules/impersonation/cookie.ts`**: as above.
- **New `src/app/api/admin/impersonation/route.ts`**: POST and DELETE.
- **New `src/components/ImpersonateButton.tsx`** (client): calls POST, then navigates to `/dashboard`.
- **`src/app/(admin)/admin/[[...nextadmin]]/page.tsx`**: when `params.nextadmin` is `["user", id]` (model segment matched case-insensitively, `id` not `new`), load that user and render `ImpersonateButton` next to `<NextAdmin>`. For the admin's own record or another admin it is disabled with the reason (IMP-6). This uses a page we already own, instead of depending on next-admin's action API.
- **New `src/components/ImpersonationBanner.tsx`** + CSS module (client): name, email, and **Stop impersonating** (calls DELETE, then goes to `/admin`).
- **`src/app/(main)/(app)/layout.tsx`**: read `getSessionContext()` and render the banner above `AppNav` when impersonating. Set the tab-title prefix via `generateMetadata`/`title.template` (IMP-3, SHOULD).

### Background jobs

None. Jobs triggered while impersonating (e.g. manual discovery leading to `prospect/draft.requested`) run for the target user, as they would if the user had triggered them.

### External providers

No change. Actions taken while impersonating call Unipile, RocketReach and the AI provider exactly as the user's own actions do.

## 8. Tasks

- [x] `src/modules/impersonation/cookie.ts`. (IMP-5)
- [x] `getSessionContext` and effective-user resolution in `src/lib/session.ts`; `getAdminAccess` on the real user. (IMP-2, IMP-4, IMP-5)
- [x] `POST` / `DELETE /api/admin/impersonation`; logout clears the cookie. (IMP-1, IMP-4)
- [x] `ImpersonateButton` on `/admin/user/{id}`. (IMP-6)
- [x] `ImpersonationBanner` in the app layout, plus the tab-title prefix. (IMP-3)
- [x] `scripts/test-impersonation.ts` + `npm run test:impersonation`, demo providers only. Covers:
  - IMP-1: non-admin, self, other admin, unknown user, already impersonating.
  - IMP-2: effective-user resolution returns the target's campaigns and leads; an approval counts toward the target's `ApprovalUsage`.
  - IMP-4: admin removed from `ADMIN_EMAILS`; target deleted.
  - IMP-5: a tampered cookie and a cookie with another admin's ID are ignored.
- [x] Manual browser check:
  - On `/admin/user/{id}`, the button shows for normal users and not for self or other admins.
  - Clicking it lands on `/dashboard` as the user, and the banner shows on every page.
  - Stop returns to `/admin`.
  - A second browser is unaffected.
- [x] Re-run `test:foundation`, `test:messages` and `test:approval-limit`, because the session helpers changed.
- [x] Fold back: amend INV-1, add `AUTH-5` (impersonation) to `product.md`, add the routes to §5, add a README note under `ADMIN_EMAILS`, and set this spec to `Implemented`.

## 9. Open questions

- ~~**Q1. Can an admin impersonate another admin?**~~ Decided: no (IMP-1).

## 10. Changelog

- 2026-12-05 — Draft created.
- 2026-12-05 — Simplified: impersonation can do everything the user can; no reason, blocking, audit log or time limit; started from an Impersonate button on `/admin/user/{id}`.
- 2026-12-05 — Approved, with Q1 decided: admins can't impersonate other admins.
- 2026-12-05 — Implemented. Verified by `npm run test:impersonation`, re-runs of `test:foundation`, `test:messages` and `test:approval-limit`, and a browser check of the full flow (button on `/admin/user/{id}`, disabled on own record, banner and tab title on every page, second browser unaffected, Stop back to `/admin`). Folded back into product.md (INV-1, AUTH-5, §5) and the README.
- 2026-12-05 — Implementation note: the Impersonate button is a floating card at the bottom right, because next-admin's fixed sidebar covers anything placed above the page.
