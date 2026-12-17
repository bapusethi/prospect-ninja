# 004 — Versioned system prompt and admin prompt playground

- **Status:** Implemented
- **Owner:**
- **Created:** 2026-12-09
- **Related:** product.md §4.5 (AI-2, AI-3), §3 (INV-9); spec 002 (admin access)

## 1. Problem

The system prompt that writes outreach drafts (`AI_SYSTEM_PROMPT` in `src/modules/ai/facts.ts`) is hard-coded. Changing it needs a code change and a deploy. Nobody can see how a change affects draft quality on real prospects before it reaches every user. Going back to an earlier prompt means another deploy.

## 2. Goals

- The draft system prompt lives in the database as numbered, immutable versions.
- An admin picks which version is in use, and can switch back to any earlier version at any time.
- An admin can edit a prompt and generate a test draft for a real prospect **without saving anything**, then save the prompt as a new version once they are happy with it.

## 3. Non-goals

- The fit-scoring (`FIT_SYSTEM_PROMPT`) and targeting (`TARGETING_SYSTEM_PROMPT`) prompts stay in code. The table has a `key` column so they can move later without a schema change.
- Storing test generations, or comparing versions statistically.
- Calling LinkedIn (Unipile) from the playground. Only cached posts are used.
- Per-user or per-campaign prompts.

## 4. Users and scenarios

- *As an admin*, I want to edit the draft prompt and generate a draft for a chosen prospect, so that I can judge the effect of my change on real data before anyone else sees it.
- *As an admin*, I want to save a prompt I'm happy with as a new version and make it the one in use, so that every user's next draft uses it.
- *As an admin*, I want to make an earlier version active again, so that I can roll back a change that made drafts worse.

## 5. Requirements

Prefix: `PRM` (prompt).

### PRM-1 — Immutable versions

System prompts MUST be stored as rows of `SystemPromptVersion` (`key`, `version`, `content`, `note`, author, time). Saving MUST always create version N+1 for that key. A version MUST NOT be edited or deleted through the app.

**Acceptance criteria**

- [x] Given the latest version is v2, when an admin saves, then v3 is created and v1 and v2 are unchanged.
- [x] Given a prompt that is empty after trimming, or longer than 20,000 characters, when an admin saves, then they get 400 and nothing is created.
- [x] The prompt models are read-only in the generic `/admin` (next-admin) screens.

### PRM-2 — Exactly one active version per key

`ActiveSystemPrompt` holds one row per key that points at the version in use. An admin MAY make any version of that key active. They can save and activate in one step ("Save & make active"), or activate an existing version later.

**Acceptance criteria**

- [x] Given v1 is active, when an admin activates v2, then v2 is the only active version.
- [x] Given v3 is active, when an admin activates v1, then real drafts use v1 again.
- [x] The migration seeds v1 with the prompt that was in code and makes it active.

### PRM-3 — Real drafting uses the active version

Every AI draft (prospect messages, bulk and background generation, lead outreach) MUST use the active `outreach_draft` version. If there is no active version or the database read fails, drafting MUST fall back to the prompt in code (`DEFAULT_DRAFT_SYSTEM_PROMPT`) and log it. The demo provider is rule-based and doesn't use a prompt.

**Acceptance criteria**

- [x] Given v2 is active, when a prospect draft is generated, then the AI call uses v2's content.
- [x] Given no active version, when a draft is generated, then the code prompt is used and drafting succeeds.

### PRM-4 — Prompt version on every draft

The audit event written when a draft is generated (`MessageAuditEvent` for prospects, `LeadOutreachEvent` for leads) MUST record `promptVersion` in its metadata: the version number, or `null` when the code fallback or the demo provider was used.

**Acceptance criteria**

- [x] Given v2 is active, when a prospect draft is generated, then the `generated` audit event's metadata has `promptVersion: 2`.

### PRM-5 — Admin-only prompt playground

`/admin/prompts` MUST be available only to admins (`ADMIN_EMAILS`, the same check as spec 002). Signed-out visitors are sent to log in. Signed-in non-admins get 404, and so do the `/api/admin/prompts*` routes. The page lists versions, preloads the latest version into an editor, and offers **Save as new version**, **Save & make active**, and **Activate** on any version.

**Acceptance criteria**

- [x] Given a non-admin, when they open `/admin/prompts` or call any `/api/admin/prompts*` route, then they get 404.
- [x] Given an admin, when they open `/admin/prompts`, then the editor holds the latest version and the active version is marked.

### PRM-6 — Test drafts write nothing

In the playground an admin picks any prospect (from any user) and generates a draft with the prompt in the editor, saved or not. The draft MUST be built with the same fact pack as real drafting, using only the prospect's **cached** recent posts. The test MUST NOT call Unipile, and MUST NOT create or change any row (no `OutreachMessage`, no audit event, no `Prospect` update). The result shows the message, its length against the 300-character limit, the personalisation reason, evidence, confidence, provider, model and latency. The admin can also generate with the active version side by side.

**Acceptance criteria**

- [x] Given an admin tests a prospect, then the `OutreachMessage`, `MessageAuditEvent` and `Prospect` rows are unchanged afterwards.
- [x] Given a campaign whose product description is a placeholder, when the admin tests a prospect in it, then they get the same 400 that real drafting gives.
- [x] Given `AI_PROVIDER=demo`, the page says the prompt is not used.

### PRM-7 — Prompt text on every draft

Added 2026-12-17. The `generated` audit event (`MessageAuditEvent` for prospects, `LeadOutreachEvent` for leads) MUST also record `systemPrompt` in its metadata: the exact system prompt text sent to the model. This is the active version's text, or the prompt in code when the fallback was used (whose text can change between deploys, so the version number alone can't recover it). It is `null` for demo output. Each event stores the full text (a few KB), rather than a reference.

**Acceptance criteria**

- [x] Given v3 is active, when a prospect draft is generated, then the `generated` event's metadata has `systemPrompt` equal to v3's content.
- [x] Given no active version, when a draft is generated, then the metadata has `promptVersion: null` and `systemPrompt` equal to the prompt in code.

## 6. Invariants touched

- **INV-9 Facts only.** The fact pack and output schema are unchanged. Only the instructions text becomes editable, so an admin can weaken the rules. That risk is accepted: only admins can change it, every version is kept, and rollback is one click.
- **INV-4 Demo is never real.** Unchanged. Demo output is still labelled.

## 7. Design

### Data model

Migration `0013_system_prompts`:

- `SystemPromptVersion(id, key, version, content, note, createdById → User SetNull, createdAt)` with `@@unique([key, version])`.
- `ActiveSystemPrompt(key PK, versionId unique → SystemPromptVersion Restrict, activatedById, activatedAt)`. One row per key guarantees a single active version.
- Seeds `outreach_draft` v1 from the code prompt and activates it.

### API

All routes return 404 to non-admins and 401 when signed out.

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| GET | `/api/admin/prompts?key=` | – | `{ versions, activeVersionId }` | – |
| POST | `/api/admin/prompts` | `{ key, content, note, activate }` | `{ version }` | 400 validation |
| POST | `/api/admin/prompts/[id]/activate` | – | `{ version }` | 400 unknown id |
| GET | `/api/admin/prompts/prospects?q=` | – | `{ prospects }` (max 20) | – |
| POST | `/api/admin/prompts/test` | `{ prospectId, content, messageType? }` | `{ draft, latencyMs }` | 400, 429 |

### Modules and UI

- `src/modules/prompts/service.ts`: `getActivePrompt`, `listVersions`, `createVersion`, `activateVersion`, `testDraftForProspect`.
- `src/modules/ai/*`: `generate(context, { systemPrompt })`, plus `promptVersion` on the generated draft.
- `src/modules/outreach/service.ts`: `buildProspectDraftContext` is shared with the playground.
- `src/app/(admin)/admin/prompts/page.tsx` + `src/components/admin/PromptPlayground.tsx`.

### Background jobs

None new. Inngest draft generation goes through `draftProspect` and picks up the active prompt.

### External providers

The test endpoint calls the configured AI provider once per click (twice with compare). It is rate-limited to 20 calls per admin per minute. It never calls Unipile.

## 8. Tasks

- [x] Migration
- [x] Service logic
- [x] API routes
- [x] UI
- [x] Test script `scripts/test-system-prompts.ts`
- [x] Update `product.md` and README

## 9. Open questions

- Move the fit and targeting prompts too? (Same table, new keys.)

## 10. Changelog

- 2026-12-09 — Draft created, approved and implemented.
- 2026-12-17 — Added PRM-7: generated events also record the system prompt text.
