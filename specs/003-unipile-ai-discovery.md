# 003 — Unipile discovery with AI match scoring

- **Status:** Implemented
- **Owner:**
- **Created:** 2026-12-07
- **Related:** product.md §4.3 (DISC), CAMP-7

## 1. Problem

Discovery used RocketReach. Its results were filtered by a keyword score that could not read the campaign description, so weak matches became prospects and drafts were generated for them. Every user already links their own LinkedIn account through Unipile.

## 2. Goals

- Find prospects with LinkedIn Classic people search on the user's own linked account.
- Have the AI rate each candidate 1–100 against the campaign, and add only those at or above a per-campaign minimum.
- Keep every AI verdict and every AI call for accounting.

## 3. Non-goals

- Sales Navigator or Recruiter search.
- Removing the RocketReach code (it stays, unused).
- Re-scoring candidates already evaluated for a campaign.

## 4. Users and scenarios

- *As a user* I describe who I want in the campaign description, click Discover, and get up to 15 people the AI rates as good matches, each with a draft.
- *As an operator* I can see how many people were scored, how many were rejected and what the AI calls cost.

## 5. Requirements

Prefix: `UAD`.

### UAD-1 — LinkedIn search via Unipile

Discovery MUST use `POST /v2/{account_id}/linkedin/search/people` on the user's live Unipile account. Titles and exclusions go into `advanced_keywords.title` (`"A" OR "B" NOT "C"`); locations and industries are resolved to LinkedIn ids with `GET /v2/{account_id}/linkedin/search/parameters` and dropped if they do not resolve. Paging uses `next_cursor`, capped at 5 pages per run. Without a live account, discovery MUST use the demo catalog.

- [x] Filter building, id resolution, record mapping, page cap and reconnect messages — `npm run test:unipile-discovery`.

### UAD-2 — Bulk AI fit scoring

Candidates MUST be scored 1–100 by the configured AI provider, one call per batch of up to 15 candidates (campaign context sent once per batch), at most 2 calls in flight. Candidates the model leaves out MUST get one retry; still-missing candidates are left unevaluated. Unknown or duplicate keys in the output MUST be ignored and scores clamped to 1–100. Demo data MUST be scored by local rules (no API cost).

- [x] 32 candidates → 3 calls; omitted keys retried once; bad keys ignored — `npm run test:discovery`.

### UAD-3 — Minimum match score

Each campaign MUST have `minMatchScore` (1–100, default 50). Only candidates with score ≥ `minMatchScore` become prospects, highest score first, up to the daily quota (CAMP-3). The prospect's `matchScore` and `matchReasons` are the AI's.

- [x] Only qualifying candidates are added, best first; raising the minimum adds fewer — `npm run test:discovery`.

### UAD-4 — Evaluation accounting

Every candidate MUST get a `ProspectEvaluation` row (unique per campaign + external id) with score, reasons, the minimum at the time and a decision: `added`, `qualified` (passed but quota full), `below_threshold`, `excluded`, `duplicate` or `stale`. Every AI call MUST get an `AiScoringBatch` row with provider, model, candidate count, input/output tokens, latency and status (`ok`, `partial`, `failed`). Rows are written as each batch finishes, so a later failure never re-charges scored candidates.

- [x] Rows and decisions are written; an AI failure keeps earlier batches and adds no prospects — `npm run test:discovery`.

### UAD-5 — Later runs

A run MUST add `qualified` candidates from earlier runs before searching, MUST resume the search from the campaign's saved cursor, and MUST NOT search when the backlog covers the quota. Editing the description or targeting MUST clear the cursor and mark `qualified` rows `stale`.

- [x] Day 2 uses the backlog, resumes from the cursor and never re-scores — `npm run test:discovery`.

## 6. Invariants touched

INV-5 (daily quota) and INV-6 (no duplicate prospects) still hold: insertion happens under the per-campaign advisory lock with the existing duplicate check.

## 7. Design

### Data model

Migration `0012_unipile_ai_scoring`: `Campaign.minMatchScore` (default 50), `Campaign.discoveryCursor`, tables `ProspectEvaluation` and `AiScoringBatch`.

### Modules and UI

- `src/modules/integrations/unipileClient.ts` — `searchPeople`, `searchParameters`.
- `src/modules/discovery/unipileProvider.ts` — the discovery provider; `src/modules/discovery/index.ts` selects it.
- `src/modules/ai/fit.ts` — batch schema, prompt, output normalisation; `scoreFitBatch` on every `AiProvider`.
- `src/modules/prospects/service.ts` — `discoverForCampaign` flow, `getEvaluationSummary`.
- Campaign form: "Minimum AI match score". Campaign page: today's scoring summary.

### External providers

Unipile search runs on the user's LinkedIn account, so pages per run are capped. A rejected saved cursor (HTTP 400) restarts the search once. AI rate limits and errors fail the run; Inngest retries it.

## 10. Changelog

- 2026-12-07 — Implemented.
