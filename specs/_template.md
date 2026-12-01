# NNN — Feature name

- **Status:** Draft | Approved | In progress | Implemented | Superseded
- **Owner:**
- **Created:** YYYY-MM-DD
- **Related:** product.md §X, other specs, issues

## 1. Problem

What hurts today, for whom, and how we know. One or two paragraphs.

## 2. Goals

- Goal 1 (measurable if possible)

## 3. Non-goals

- What this spec deliberately does not cover.

## 4. Users and scenarios

Short user stories: *As a … I want … so that …*

## 5. Requirements

Prefix: `XXX` (pick a short, unused prefix).

### XXX-1 — Title

Statement using MUST / SHOULD / MAY.

**Acceptance criteria**

- [ ] Given …, when …, then …
- [ ] …

### XXX-2 — Title

…

## 6. Invariants touched

List any invariant from `product.md` §3 this change interacts with, and confirm it still holds.

## 7. Design

### Data model

Prisma changes and the migration name.

### API

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |

### Modules and UI

Which `src/modules/*` services and which pages/components change.

### Background jobs

Inngest events/functions, cron changes.

### External providers

Unipile / RocketReach / AI provider calls, rate limits, failure handling, demo-mode behaviour.

## 8. Tasks

- [ ] Migration
- [ ] Service logic
- [ ] API routes
- [ ] UI
- [ ] Test script / manual checks
- [ ] Update `product.md` and README

## 9. Open questions

- …

## 10. Changelog

- YYYY-MM-DD — Draft created.
