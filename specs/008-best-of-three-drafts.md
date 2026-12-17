# 008 — Best of three: write 3 drafts and let the judge pick one

- **Status:** Implemented
- **Owner:**
- **Created:** 2026-12-17
- **Related:** spec 007 (the LLM judge, `src/modules/ai/judge.ts`); spec 004 (PRM-7, the `generated` audit event); product.md §4.5 (AI-3, AI-4, AI-5, AI-9)

## 1. Problem

Real drafting writes one draft per prospect and stores it, good or bad. Spec 007 gave us a judge that scores connection notes against a rubric, but only in the admin playground. Writing a single draft means one weak draft (no real detail, 304 characters, a banned phrase) goes straight to the user's approval queue, and the user has to fix it or regenerate by hand.

The playground already shows that drafts written by the same prompt for the same prospect vary a lot in score. Writing three and keeping the one the judge scores highest should lift the quality of what users see, at the cost of more LLM calls.

## 2. Goals

- When the app drafts a prospect's outreach, it writes **3 candidate drafts**, judges them in **one** judge call (spec 007, JDG-1a), and stores the highest-scoring one as the draft.
- The user sees exactly one draft, as today. The approval workflow does not change.
- A failed judge never blocks drafting: the app still stores a draft.
- What the judge decided is recorded in the `generated` audit event, so we can measure whether best-of-3 helps.

## 3. Non-goals

- Changing the rubric, the judge prompt or the default weights. The judge is used exactly as spec 007 defines it, with `DEFAULT_WEIGHTS`.
- Showing the other two candidates to the user, or letting them pick. (Possible later spec; see Q2.)
- Rewriting or repairing drafts based on the judge's reasons.
- Blocking a draft because its score is low. The best of the three is stored even if it scores badly (see Q4).
- Judging follow-ups or `professional` messages. The rubric is for connection notes only (see Q1).
- Sending anything. Nothing is sent without a person's approval (INV, unchanged).

## 4. Users and scenarios

- *As a user*, I want the draft in my approval queue to be the strongest of several attempts, so that I edit less and send better notes.
- *As an admin*, I want to see for each generated draft what the three candidates scored and which won, so that I can tell whether best-of-3 is worth its cost.

## 5. Requirements

Prefix: `BO3` (best of three).

### BO3-1 — Three candidates, one judge call

When a prospect's draft is generated (`draftProspect` in `src/modules/outreach/service.ts`, used by single and campaign-wide generation), the app MUST:

1. Build the draft context once (same posts, same facts for every candidate).
2. Write `CANDIDATE_COUNT` (3) drafts in parallel with the active prompt (`Promise.allSettled`, so one failure does not lose the others).
3. Judge every written candidate in one `judgeConnectionNotes` call, with the judge model (`JUDGE_MODEL`, else the drafter's).
4. Score each judgement with `scoreJudgement(judgement, DEFAULT_WEIGHTS)`.
5. Store the winner (BO3-2) exactly as a single draft is stored today.

`CANDIDATE_COUNT` MUST be a constant in one place, so changing it is a one-line change. It MUST NOT exceed `MAX_JUDGE_BATCH` (5).

**Acceptance criteria**

- [x] Given a prospect, when a draft is generated, then 3 draft calls and exactly 1 judge call are made, and 1 `OutreachMessage` is stored.
- [x] Given campaign-wide generation over 4 prospects, then each prospect gets 3 draft calls and 1 judge call.

### BO3-2 — Picking the winner

- The winner is the candidate with the **highest total score**.
- Ties go to the candidate with the higher C1 value (specific real detail), then the lower P5 penalty, then the one written first.
- Gated candidates (over 300 characters, empty, leftover placeholder) score the minimum (spec 007, JDG-2), so any ungated candidate beats them.
- Candidates that were not scored (`judgeError`) MUST NOT win over a scored one.

**Acceptance criteria**

- [x] Given scores 2.5, 4.0 and 3.75, then the second candidate is stored.
- [x] Given a 305-character candidate and two others, then the 305-character one is never stored unless all three are gated.

### BO3-3 — Fallbacks: drafting never fails because of the judge

- If the judge call fails or none of the candidates is scored, the app MUST store a draft anyway: the first candidate that is not gated, else the first candidate written. The audit event records that the judge failed and why.
- If only 1 or 2 candidates were written, they are judged and the best is stored. If none was written, generation fails exactly as it does today.
- Demo mode (`AI_PROVIDER=demo`): the judge runs only its code checks (spec 007); the winner is picked from those scores.

**Acceptance criteria**

- [x] Given the judge throws, then a draft is still stored and the audit event has `judge.error`.
- [x] Given 1 of 3 draft calls fails, then the other 2 are judged and the better one is stored.

### BO3-4 — Recorded in the audit event

The `generated` `MessageAuditEvent`'s `metadata` MUST add a `judge` object:

```ts
judge: {
  candidates: Array<{
    body: string;               // the candidate's message
    score: number | null;       // null when not scored
    gate: "G1" | "G2" | "G4" | null;
    error?: string;             // draft or judge error for this candidate
  }>;
  winnerIndex: number;          // index into candidates
  picked: "score" | "fallback"; // fallback = BO3-3
  error?: string;               // judge call error
  provider: string;
  model: string;
  latencyMs: number;
}
```

No new columns or tables (see Q3). `bodySnapshot` stays the stored (winning) body.

**Acceptance criteria**

- [x] Given a generated draft, then its `generated` audit event holds all 3 candidates, their scores and the winner's index.

### BO3-5 — Can be switched off

A `DRAFT_CANDIDATES` env var (default `3`, range `1`–`5`) sets the count. `1` MUST behave exactly as drafting does today: one draft call, no judge call, no `judge` metadata.

**Acceptance criteria**

- [x] Given `DRAFT_CANDIDATES=1`, then one draft call and no judge call are made.

### BO3-6 — Shown in the admin

Admins MUST be able to see the judge's pick without reading raw audit JSON. It is read from the latest `generated` audit event; nothing new is stored.

- The OutreachMessage list in `/admin` has a **Judge score** column: the kept draft's score and the number of candidates ("4.75 · best of 3"), "(fallback)" when BO3-3 applied, and "—" when the draft was not judged.
- The message's detail page (`/admin/OutreachMessage/{id}`) has a **Judge** panel listing every candidate with its score, gate or error, the kept one highlighted, the judge's model and latency, and a note when the message was edited after the pick.

**Acceptance criteria**

- [x] Given a judged message, then the list shows its score and the detail panel shows all candidates.
- [x] Given a message drafted without the judge, then the list shows "—" and the panel says it was not judged.

## 6. Invariants touched

- Drafts are never sent without a person's approval: unchanged. The judge only picks which draft goes to the queue.
- AI-4 (never overwrite an approved, rejected or edited draft): unchanged, checked before any candidate is written.

## 7. Design

### Data model

None. The candidates and scores go in the existing `MessageAuditEvent.metadata` JSON.

### API

No new routes. `POST /api/v1/prospects/:id/generate`, `/messages/:id/generate` and `/campaigns/:id/generate-messages` keep their requests and responses.

### Modules and UI

- `src/modules/ai/judge.ts`: add a pure `pickBest(results: JudgeResult[], weights)` returning the winner index and why (BO3-2, BO3-3). Browser-safe, like the rest of the file.
- `src/modules/ai/judgeCompletion.ts` (new): `judgeCompletion()`, moved from `src/modules/prompts/playground.ts` so drafting and the playground share it.
- `src/modules/ai/bestOf.ts` (new): `writeBestDraft(context, { generate, complete, count })` writes the candidates, judges them, picks and builds the audit record. No database or env imports, so it is tested offline.
- `src/modules/outreach/service.ts` (`draftProspect`): calls `writeBestDraft` and adds `judge` to the audit metadata.
- `src/lib/env.ts`: `DRAFT_CANDIDATES`.
- UI: none for users. Admin (BO3-6): a Judge score column in `nextAdminOptions.tsx`, and `src/components/admin/JudgePanel.tsx` on the message's detail page. `latestBestOf` and `bestOfLabel` in `bestOf.ts` read the audit event for both.

### Background jobs

Campaign-wide and background generation (AI-5) call `draftProspect`, so they get best-of-3 too. Each prospect now costs 4 LLM calls instead of 1. The 350 ms OpenAI throttle stays per prospect; candidates within a prospect run in parallel.

### External providers

Per prospect: 3 draft calls + 1 judge call (temperature 0). Roughly 4× the LLM cost and about 2× the latency of one draft (drafts run in parallel, then the judge). No Unipile change: posts are fetched once per prospect, as today.

## 8. Tasks

- [x] `pickBest` in `judge.ts`, with tests in `scripts/test-connection-judge.ts`
- [x] Shared `judgeCompletion`
- [x] `draftProspect`: candidates, judge, pick, audit metadata
- [x] `DRAFT_CANDIDATES` env var
- [x] `scripts/test-best-of-three.ts` (`npm run test:best-of-three`): stubbed provider and judge; winner, ties, gates, judge failure, partial failure, count 1
- [x] Update `product.md` (AI-3, AI-5, AI-9) and spec 007's non-goals

## 9. Open questions

All settled with the recommended answers on approval.

1. **Which drafts?** Settled: prospect (campaign) drafts only, which are sent as LinkedIn connection notes and match the rubric. Lead outreach (`src/modules/lead-outreach`) writes `professional` and `follow_up` messages, which the rubric does not cover: leave it as is.
2. **The two losers.** Settled: keep them only in the audit event, not shown to users. Alternative: show them as "Other options" the user can swap in before approving (needs UI and a small model change).
3. **Store the score on the message?** Settled: no, audit metadata only, until we know we want to sort or filter by it.
4. **Minimum score.** Settled: none. Always store the best of the three, even if it scores low; the user still reviews every draft.
5. **Cost.** Settled: 4× LLM calls per prospect is accepted for all users. `DRAFT_CANDIDATES` lowers it.

## 10. Changelog

- 2026-12-17 — Draft created.
- 2026-12-17 — Approved with the recommended answers to every open question.
- 2026-12-17 — Implemented. Checks: `npm run test:best-of-three` (offline, stubbed drafter and judge), `npm run test:connection-judge` and `npx tsc --noEmit`. Not yet run against a live AI provider.
- 2026-12-17 — Added BO3-6: the judge score in the admin list and a Judge panel on the message detail page. Checked by hand against a local database, with one draft written by the demo provider and one hand-made judge record.
