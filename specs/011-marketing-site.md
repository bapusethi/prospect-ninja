# 011 — Public website: home, pricing and legal pages

- **Status:** In progress (built; content not approved for publishing)
- **Owner:**
- **Created:** 2026-12-27
- **Related:** product.md §1, §4.1 (AUTH), §4.13 (PAY); spec 010; `src/config/marketing.ts`

## 1. Problem

There is no public website: `/` sends visitors straight to the login page. Early-stage B2B founders can't see what the product does, what it costs or how their data is handled before signing up.

## 2. Goals

- A home page, a pricing page, and privacy and terms pages in the existing app.
- Nothing unconfirmed (price, login address, legal text) can reach production by accident.

## 3. Non-goals

- A separate application, a CMS, a blog or analytics.
- Changes to authentication, billing, Stripe prices or the free period.
- Final legal text. The drafts need approval and a legal review.

## 4. Users and scenarios

- *As a founder*, I want to understand the product and its price, so that I can decide to try it.
- *As a user*, I want a Log in button, so that I can reach the app.
- *As the team*, we want to review drafts without publishing them.

## 5. Requirements

Prefix: `WEB`.

### WEB-1 — Home page

`/` MUST send signed-in users to `/dashboard`. For signed-out visitors it shows the home page when published, and otherwise goes to `/login`, as before. The page has a headline and subheadline, three steps, the audience, pricing, questions and a call to action.

**Acceptance criteria**

- [x] Given home isn't approved, when a signed-out visitor opens `/`, then they reach `/login`.
- [x] Given a signed-in user, when they open `/`, then they reach `/dashboard`.
- [x] Given home is shown but pricing is hidden, then no price or pilot length appears on it.

### WEB-2 — Approval switches

Each page has an `approved` switch in `src/config/marketing.ts`, all starting off. An unapproved page MUST be hidden: `/pricing`, `/privacy` and `/terms` return 404 and nothing links to them. `MARKETING_SHOW_DRAFTS=true` shows drafts with a Draft banner and `noindex`, and MUST be ignored in production (`VERCEL_ENV=production`, or a production build outside Vercel).

**Acceptance criteria**

- [x] Given no approval, then the three pages return 404 and their responses contain none of the draft content.
- [x] Given drafts are on in production, then the pages stay hidden.
- [x] Given drafts are on outside production, then each page has a Draft banner and `noindex`.

### WEB-3 — Pricing

The price, currency and pilot length come from `src/config/marketing.ts`. Pricing MUST NOT publish without a currency, even when approved. These values are display only: Stripe sets the charge and `FREE_PERIOD_DAYS` the free period, so they must match.

**Acceptance criteria**

- [x] Given pricing is approved but the currency is null, then it stays hidden.

### WEB-4 — Login and sign-up links

Links go to this app's `/login` and `/register`. `APP_BASE_URL` moves them to another origin. An invalid value is ignored and logged. No address is written in the code.

**Acceptance criteria**

- [x] Given no `APP_BASE_URL`, then the links are `/login` and `/register`.
- [x] Given an https origin, then the links use it; given an invalid or non-https value, then they don't.

### WEB-5 — Legal drafts

`/privacy` and `/terms` are drafts. Every unconfirmed fact is marked `[TO CONFIRM: …]`, and a document containing one MUST NOT publish, even when approved.

**Acceptance criteria**

- [x] Given a legal page is approved but still has a marker, then it stays hidden.

## 6. Invariants touched

None change. The pages read no user data. Middleware and session checks are untouched.

## 7. Design

- **Data model, API, background jobs, external providers:** no changes.
- **Pages:** `src/app/(main)/page.tsx` and `src/app/(main)/(marketing)/{pricing,privacy,terms}`, rendered per request so the environment is read then.
- **Components:** `src/components/marketing/*`. Only `SiteHeader`, `HeroScene`, `ScrollProgress` and `Reveal` run in the browser, and they get what they show as props, so no draft content is in the browser bundle.
- **Look:** light only. White and off-white, charcoal text, orange kept for the main call to action and small accents. The recurring idea is an editor's pen on paper: you have the final say on every message. All motion is off with `prefers-reduced-motion`, and content shows without JavaScript.

## 8. Tasks

- [x] Settings and approval switches
- [x] Pages and components
- [x] `tests/marketing.test.ts`, `e2e/marketing.spec.ts`
- [x] Update `product.md`, README and `.env.example`
- [ ] Approvals (section 9), then publish

## 9. Open questions

- Q1. (Aditya) Is $99 a month final, and in which currency? Spec 010 and the README give Starter as AUD $99.
- Q2. (Aditya) Is the 7-day free pilot final, and is it automatic? It needs `BILLING_ENFORCED=true` and Stripe.
- Q3. (Aditya) Should Growth be shown? One plan is shown for now.
- Q4. (Aditya) The facts marked in the legal drafts, and a legal review.
- Q5. (Bapu) The app's final address and the website's domain. Sessions don't carry across domains.
- Q6. The website says Prospects37; the app says Prospect Ninja. Which name stays?
- Q7. Deleting a user with message history fails (`MessageAuditEvent.actorUserId` is RESTRICT), and stored webhook events outlive the account. Settle both before promising deletion.

## 10. Changelog

- 2026-12-27 — Plan approved. Built with every page unapproved.
- 2026-12-27 — Redesigned: floating navigation, light theme, understated motion.
- 2026-12-27 — Second design pass: pen-and-paper identity, a stepped hero example, a staircase for the three steps.
- 2026-12-27 — Layout fixed: one container, one 12-column grid and one spacing scale; three equal steps; animations never hide content.
- 2026-12-27 — Illustrations: faceless geometric figures (`figures.tsx`, inline SVG) for the steps, the audience and the questions. Tighter section spacing.
- 2026-12-27 — How it works: one row per step, the same illustration beside a tinted text card.
- 2026-12-28 — Motion: the figures in How it works type, write and shake hands (`figures.module.css`). A slowly drifting outlined grid on the home page (`Backdrop.tsx`), fixed behind the page.
