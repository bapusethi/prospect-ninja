# 007 — LLM-as-judge for connection notes, in the prompt playground

- **Status:** Draft
- **Owner:**
- **Created:** 2026-12-17
- **Related:** spec 004 (PRM-5, PRM-6: admin prompt playground); product.md §4.5 (AI drafting); `src/modules/ai/facts.ts` (fact pack)

## 1. Problem

The admin playground (spec 004) shows one draft at a time. To tell whether a change to the prompt makes connection notes better, an admin has to read every draft and judge it from memory. Nothing is measured, so two prompt versions can't be compared fairly, and one lucky or unlucky draft misleads.

We know what a good connection note looks like (section 5, JDG-3). This spec turns that into a rubric that an LLM judge applies. The judge gives each draft a score from 0 to 1. The playground writes several drafts per run and scores each one.

## 2. Goals

- One module, `src/modules/ai/judge.ts`, takes a prospect (profile and recent activity), the campaign and a draft. It returns a score from 0 to 1 with a breakdown for each criterion.
- The playground writes N drafts per run (3 by default) and shows each one with its score and breakdown, plus the mean, min and max.
- Checks that code can do exactly (length, banned phrases, leftover placeholders, near-duplicates in the batch) are done in code, not by the LLM.

## 3. Non-goals

- Scoring follow-ups or `professional` messages. This rubric is for `connection_request` only.
- Scoring real drafts outside the playground, storing scores, or blocking or rewriting drafts based on a score. (Possible later specs.)
- Changing the draft prompt. The rubric asks for more than the current v1 prompt does. Admins write a new prompt version in the playground, as spec 004 allows.
- Sending anything. The playground stays read-only (PRM-6): no rows are written, and LinkedIn is never called.

## 4. Users and scenarios

- *As an admin*, I want to write 3 drafts for a prospect and see each one's score, so that I can tell how good the prompt is and how much its drafts vary.
- *As an admin*, I want to see why a draft lost points (no real detail, no pilot ask, a banned phrase, 304 characters), so that I know what to change in the prompt.
- *As an admin*, I want to compare the mean score of the edited prompt against the active version, so that I only activate prompts that score higher.

## 5. Requirements

Prefix: `JDG` (judge).

### JDG-1 — One judge module

`src/modules/ai/judge.ts` MUST hold everything about the judge: the rubric, the judge's system prompt, the JSON schema for its output, the checks done in code, and the scoring maths. It MUST export:

```ts
judgeConnectionNote(input: {
  context: DraftContext;      // prospect profile, recent posts and campaign, the same as drafting uses
  message: string;            // the draft to judge
  siblings?: string[];        // other drafts from the same batch, for JDG-6
}): Promise<JudgeResult>
```

The judge MUST see the same facts the drafter saw (`buildFactPack(context)`), so it can tell whether a detail is real.

**Acceptance criteria**

- [ ] Given a prospect, a campaign and a message, when `judgeConnectionNote` runs, then it returns a `score` in [0, 1] rounded to 2 decimals, and a breakdown.
- [ ] Changing the rubric's weights or wording means editing only `judge.ts`.

### JDG-2 — Hard gates (score 0)

These MUST give a score of 0, whatever else is true. They are all checked in code, before any LLM call:

| Gate | Rule | Checked by |
| --- | --- | --- |
| G1 | Message is over 300 characters (JavaScript `.length` after trimming) | code |
| G2 | Message is empty | code |
| G4 | Leftover placeholder or template text, such as `<buyers>`, `{firstName}`, `[Company]` | code |

**Acceptance criteria**

- [ ] Given a 301-character message, then score is 0, `gate` is `"G1"`, and no LLM call is made.
- [ ] Given a 300-character message, then it is not gated (it lands in the 0.75 length band, JDG-3).

### JDG-3 — Rubric (weighted components)

Each message that passes the gates is scored on five components. The LLM rates C1–C4 as 0, 1 or 2 and quotes the exact part of the message it relied on. Code turns 0/1/2 into 0, 0.5 and 1. C5 is computed in code.

| # | Component | Weight | 2 (full) | 1 (half) | 0 |
| --- | --- | --- | --- | --- | --- |
| C1 | **Specific real detail**: one concrete thing they built or did, taken from recent activity or profile. "Congrats on <milestone>!" is optional | 0.30 | A specific, checkable detail (a product, launch, post topic, milestone) | Only something generic: their role, company name or industry | None |
| C2 | **Genuine reaction** to that detail: what it makes you picture, why it seems practical, what you're curious about | 0.20 | A short reaction specific to the detail | Generic praise ("love what you're building") | None, or only "X caught my eye" / "came across your post" |
| C3 | **Builder line naming their real buyers**, e.g. "I'm building a tool for finding and messaging <buyers> on LinkedIn." | 0.20 | Names buyers that fit this prospect's business (from their profile and the campaign ICP) | A builder line with vague buyers ("businesses", "your customers") | No builder line |
| C4 | **Pilot line and one simple, direct question**, e.g. "I'm looking for a few founders to pilot it. Would you be up for it?" | 0.15 | Pilot offer and a single yes/no-style question, at the end | One of the two only, or a vague/indirect ask | Neither |
| C5 | **Length** (code) | 0.15 | 288–299 chars → 1.0 | 270–287 or exactly 300 → 0.75; 240–269 → 0.5 | < 240 → 0.25 |

C1–C4 are weighted, not required: a draft missing one of them loses that component's points and nothing more (no caps).

`base = 0.30·C1 + 0.20·C2 + 0.20·C3 + 0.15·C4 + 0.15·C5`

**Acceptance criteria**

- [ ] Given a 295-character message rated 2 on C1–C4 with no penalties, then score is 1.00.
- [ ] Given the same message at exactly 300 characters, then score is 0.96.
- [ ] Given a quote from the LLM that is not a substring of the message, then that component is rated 0 and the breakdown says so (the judge can't cite words that aren't there).

### JDG-4 — Penalties (subtracted from `base`)

| # | Penalty | Points | Checked by |
| --- | --- | --- | --- |
| P1 | Banned phrase, case-insensitive: "Interested in hearing more?", "Could that be useful for you?", "without more hours", "small tool" | −0.25 each | code |
| P2 | AI-sounding words or phrasing, e.g. "delve", "leverage", "streamline", "seamless", "game-changer", "revolutionize", "elevate", "unlock", "empower", "cutting-edge", "resonate", "I came across", "I hope this finds you well"; plus any the LLM flags | −0.05 each, at most −0.20 | code list + LLM |
| P3 | Lists features (two or more product features or capabilities named) | −0.15 | LLM |
| P4 | Near-duplicate of an earlier draft in the same batch (JDG-6) | −0.10 | code |
| P5 | Fabrication: states a "fact" about the prospect that isn't in the profile or recent activity. A fabricated detail also earns nothing on C1 | −0.25 | LLM |

`score = clamp(base − penalties, 0, 1)`, rounded to 2 decimals.

**Acceptance criteria**

- [ ] Given a message containing "small tool", then P1 applies once and the breakdown names the phrase.
- [ ] Given a message with five AI-sounding words, then P2 is −0.20, not −0.25.
- [ ] Given a 295-character message rated 2 on C2–C4 whose only detail is invented, then C1 is 0, P5 applies, and score is 0.45: below the same draft with no detail at all (0.70), but well above 0. The fabrication penalty (0.25) is smaller than the weight of C1–C4 (0.85), so it never outweighs them.

### JDG-5 — Judge output

`JudgeResult` MUST contain: `score`; `gate` (`null`, `G1`, `G2` or `G4`, with the reason); `length`; for each of C1–C5 its rating, weight, points, quote and one-sentence reason; the list of penalties applied, with what matched; the judge's provider and model; and latency.

The LLM call MUST use structured output (JSON schema, as drafting does) with temperature 0. If the judge call fails or its output doesn't parse, the draft MUST still be shown, with "not scored" and the error. A failed judge MUST NOT count as a score of 0.

**Acceptance criteria**

- [ ] Given the judge model returns invalid JSON, then the playground shows the draft with "Not scored: <error>", and the batch statistics leave it out.

### JDG-6 — Batch variety

When `siblings` are given, code MUST flag a draft as a near-duplicate of an earlier one if both open with the same first 6 words (lower-cased, punctuation removed) or their word-trigram Jaccard similarity is ≥ 0.5. Only the later draft of the pair is penalised (P4). The batch summary MUST show a variety figure: 1 − the mean pairwise trigram Jaccard.

**Acceptance criteria**

- [ ] Given three drafts where #3 starts with the same 6 words as #1, then only #3 gets P4.

### JDG-7 — Playground: N drafts, scored

The playground MUST add a **Drafts** number input (default 3, range 1–5). **Generate** then writes N drafts in parallel with the prompt in the editor, judges each one (passing the others as `siblings`), and shows:

- each draft with its character count, its score as a badge, and an expandable breakdown (JDG-5);
- the batch's mean, min and max score, and its variety figure;
- in compare mode (editor against the active version), both batches side by side with their means.

Scoring MUST run only when the message type is `connection_request`. For other types the playground works as it does today, without scores.

Each draft counts against the existing limit of 20 test drafts a minute, so a run of N uses N. Judge calls do not count against that limit.

**Acceptance criteria**

- [ ] Given an admin with a prospect chosen and the type `connection_request`, when they click Generate with Drafts = 3, then three drafts appear, each with a score and breakdown, and the batch mean/min/max is shown.
- [ ] Given Drafts = 6, then the API returns 400.
- [ ] Still writes nothing to the database and makes no Unipile call (PRM-6).

## 6. Invariants touched

- Drafts are never sent without a person's approval: unchanged. The judge only reads, and the playground writes nothing.

## 7. Design

### Data model

None. Scores are not stored.

### API

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| POST | `/api/admin/prompts/test` | existing body + `count?: 1–5` (default 1, for compatibility) + `judge?: boolean` | `{ drafts: [{ draft, judgement \| null, judgeError? }], batch: { mean, min, max, variety } \| null, recentPostsUsed, latencyMs }` | 400 bad count; 404 non-admin; 429 rate limit |

The route checks the rate limit for `count` units before generating anything.

### Modules and UI

- `src/modules/ai/judge.ts` (new): rubric constants, judge prompt, JSON schema, code checks, `judgeConnectionNote`, `summariseBatch`.
- `src/modules/prompts/playground.ts`: `testDraftForProspect` takes `count` and `judge`, and generates and judges in parallel (`Promise.allSettled`, so one failure doesn't lose the others).
- `src/components/admin/PromptPlayground.tsx`: Drafts input, score badges, breakdown, batch summary.

### External providers

The judge uses the configured AI provider (`AIProviderImpl`) with temperature 0. A run of N makes N draft calls plus N judge calls. A `JUDGE_MODEL` env var MAY pick a different model from the drafter, to reduce a model's bias toward its own writing. Demo mode: the judge returns the code-only checks (gates, C5, P1, P2, P4) and marks C1–C4 "not judged in demo mode".

## 8. Tasks

- [ ] `judge.ts` with code checks and scoring
- [ ] Judge prompt and schema
- [ ] `count` / `judge` in `testDraftForProspect` and the test route
- [ ] Playground UI
- [ ] `scripts/test-connection-judge.ts`: gates, length bands, penalties, near-duplicate detection and scoring maths (no LLM needed), plus a few hand-labelled good and bad notes run against the real judge
- [ ] Update spec 004's playground notes and `product.md`

## 9. Open questions

1. ~~Exactly 300 characters~~: settled. The top band is 288–299. Exactly 300 is allowed, in the 0.75 band.
2. ~~Weights~~: settled. C1–C4 are weighted, not required, with no caps.
3. ~~Fabrication~~: settled. A heavy penalty (P5, −0.25), not a 0 gate, and never more than C1–C4 together.
4. **Batch variety**: the drafter writes each draft separately, so it can't vary wording on purpose. Is P4 enough, or should the playground ask the drafter for all N drafts in one call (a change to the draft output)?
5. **"Drafts only, never send"**: this is a rule for the drafter and is already guaranteed by the app. The rubric doesn't score it. Agreed?
6. **Max N**: is 5 enough?

## 10. Changelog

- 2026-12-17 — Draft created.
- 2026-12-17 — Settled questions 1–3: top length band is 288–299; C1–C4 stay weighted, with no caps; fabrication is penalty P5 (−0.25), not gate G3.
