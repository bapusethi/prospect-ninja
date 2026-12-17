# 007 — LLM-as-judge for connection notes, in the prompt playground

- **Status:** Implemented
- **Owner:**
- **Created:** 2026-12-17
- **Related:** spec 004 (PRM-5, PRM-6: admin prompt playground); product.md §4.5 (AI drafting); `src/modules/ai/facts.ts` (fact pack)

## 1. Problem

The admin playground (spec 004) shows one draft at a time. To tell whether a change to the prompt makes connection notes better, an admin has to read every draft and judge it from memory. Nothing is measured, so two prompt versions can't be compared fairly, and one lucky or unlucky draft misleads.

We know what a good connection note looks like (JDG-3, JDG-4). This spec turns that into a rubric that an LLM judge applies. For one prospect and campaign, the playground writes several drafts (3 by default), the judge rates each one against every rubric item, and the admin sees the scores. The admin can change the weight of each item and see the scores update without judging again.

## 2. Goals

- One module, `src/modules/ai/judge.ts`, takes a prospect (profile and recent activity), the campaign and a draft. It returns a value for each rubric item, and a total score.
- The playground writes N drafts for the same prospect and campaign (3 by default), judges each one, and shows each draft's score and breakdown, plus the batch's mean, min and max.
- An admin can change each item's weight in the playground and see every score update at once.
- Checks that code can do exactly (length, banned phrases, AI-sounding word list, leftover placeholders) are done in code, not by the LLM.

## 3. Non-goals

This is an evaluation tool for admins, and nothing else. It lives on `/admin/prompts`. How the app writes, stores and sends drafts for users does not change.

- Changing real drafting. Users' drafts still use the active prompt version exactly as today, and are never judged or scored. (Superseded by spec 008: real prospect drafting now writes several drafts and keeps the one this judge scores best.)
- Scoring follow-ups or `professional` messages. This rubric is for `connection_request` only.
- Storing anything: drafts, judgements, scores or weights. Everything lives in the page and is gone on reload.
- Scoring real drafts outside the playground, or blocking or rewriting drafts based on a score. (Possible later specs. Spec 008 scores real drafts to pick one; it still never blocks or rewrites them.)
- Editing the rubric's wording or the judge prompt from the UI. Only the weights are adjustable.
- Changing the draft prompt. The rubric asks for more than the current v1 prompt does. Admins write a new prompt version in the playground, as spec 004 allows.
- Sending anything. The playground stays read-only (PRM-6): no rows are written, and LinkedIn is never called.

## 4. Users and scenarios

- *As an admin*, I want to write 3 drafts for one prospect and campaign and see each one's score, so that I can tell how good the prompt is.
- *As an admin*, I want to see why a draft lost points (no real detail, no pilot ask, a banned phrase, 304 characters), so that I know what to change in the prompt.
- *As an admin*, I want to change how much each rubric item counts and see the scores re-evaluated, so that I can try out what "good" should mean without paying for another run.
- *As an admin*, I want to compare the edited prompt's mean score against the active version's, so that I only activate prompts that score higher.

## 5. Requirements

Prefix: `JDG` (judge).

### JDG-1 — One judge module

`src/modules/ai/judge.ts` MUST hold everything about the judge: the rubric items and their default weights, the judge's system prompt, the JSON schema for its output, the checks done in code, and the scoring maths. So that the browser can import it, the LLM call itself is passed in by the server (`complete`, built on `AIProviderImpl.generateStructured`); `null` runs the code checks only (demo mode). It MUST export:

```ts
judgeConnectionNotes(input: {
  context: DraftContext;      // prospect profile, recent posts and campaign, the same as drafting uses
  messages: string[];         // the batch of drafts to judge (1–5)
  complete: StructuredCompletion | null;  // the LLM call; null = code checks only
}): Promise<JudgeResult[]>    // one per message, in the same order

type JudgeResult = { judgement: Judgement } | { judgeError: string }

scoreJudgement(judgement: Judgement, weights: Weights): Score   // pure; also runs in the browser
DEFAULT_WEIGHTS: Weights                                          // every item 1
```

The judge MUST see the same facts the drafter saw (`buildFactPack(context)`), so it can tell whether a detail is real. `scoreJudgement` MUST be pure (no I/O), so the playground can call it in the browser when weights change.

**Acceptance criteria**

- [x] Given a prospect, a campaign and 3 messages, when `judgeConnectionNotes` runs, then it returns 3 results in the same order, each with a value for every rubric item and the reason for each.
- [x] Changing the rubric's items, anchors or default weights means editing only `judge.ts`.

### JDG-1a — The whole batch in one judge call

`judgeConnectionNotes` MUST judge every draft in the batch with a single LLM call. The call holds the fact pack once and lists the drafts with ids (`d1`, `d2`, …). The judge returns one judgement per id.

- The code checks (gates, C5, P1, the P2 word list) MUST still run on each draft separately, in code. Gated drafts are left out of the call; if every draft is gated, no call is made.
- The judge prompt MUST tell the judge to rate each draft on its own against the rubric, and never to compare drafts with each other or rank them.
- Code MUST check that the response has exactly one judgement for each id sent. A draft whose id is missing or repeated is "Not scored". The others keep their judgements.
- Each quote MUST be a substring of the draft it is scored for, not of another draft in the batch (JDG-3).
- In compare mode, each prompt's batch is judged in its own call, so one batch never affects how the other is scored.

**Acceptance criteria**

- [x] Given 3 drafts, none gated, then exactly one judge call is made.
- [x] Given 3 drafts where #2 is over 300 characters, then one judge call is made with `d1` and `d3` only, and #2 is gated G1.
- [x] Given a response with judgements for `d1` and `d3` but not `d2`, then #2 is "Not scored" and #1 and #3 are scored.
- [x] Given a C1 quote for `d1` that appears only in `d2`, then C1 for #1 is 0.

### JDG-2 — Hard gates

These are checked in code, before any LLM call. A gated draft is not sent to the judge, and its score is the lowest possible score for the current weights (`−Σ penalty weights`, which is −4 with default weights). It is shown as "Gated: <reason>".

| Gate | Rule |
| --- | --- |
| G1 | Message is over 300 characters (Unicode code points after trimming, as the playground's counter counts). LinkedIn rejects it. |
| G2 | Message is empty. |
| G4 | Leftover placeholder or template text, such as `<buyers>`, `{firstName}`, `[Company]`. |

**Acceptance criteria**

- [x] Given a 301-character message, then it is gated G1, no LLM call is made, and with default weights its score is −4.
- [x] Given a 300-character message, then it is not gated (it gets 0.75 for length, JDG-3).

### JDG-3 — Rubric items that add points (0 to +1 each)

Each item gets a value from 0 to 1. The LLM gives C1–C4 and quotes the exact part of the message it relied on. C5 is computed in code. An item that is missing gets 0. None of them is required, and nothing caps the score.

| # | Item | 1.0 | 0.5 | 0 |
| --- | --- | --- | --- | --- |
| C1 | **Specific real detail**: one concrete thing they built or did, from recent activity or profile. "Congrats on <milestone>!" is optional | A specific, checkable detail (a product, launch, post topic, milestone) | Only something generic: their role, company name or industry | None, or the only detail is invented (see P5) |
| C2 | **Genuine reaction** to that detail: what it makes you picture, why it seems practical, what you're curious about | A short reaction specific to the detail | Generic praise ("love what you're building") | None, or only "X caught my eye" / "came across your post" |
| C3 | **Builder line naming their real buyers**, e.g. "I'm building a tool for finding and messaging <buyers> on LinkedIn." | Names buyers that fit this prospect's business (from their profile and the campaign ICP) | A builder line with vague buyers ("businesses", "your customers") | No builder line |
| C4 | **Pilot line and one simple, direct question**, e.g. "I'm looking for a few founders to pilot it. Would you be up for it?" | Pilot offer and a single yes/no-style question, at the end | Only one of the two, or a vague or indirect ask | Neither |
| C5 | **Length** (code) | 288–299 chars | 270–287 or exactly 300 → 0.75; 240–269 → 0.5 | < 240 → 0.25 |

The LLM MAY give values between the anchors (for example 0.75). Code clamps every value to [0, 1] and rounds it to 2 decimals.

**Acceptance criteria**

- [x] Given a quote from the LLM that is not a substring of the draft it is scored for, then that item's value is 0 and the breakdown says so (the judge can't cite words that aren't there).
- [x] Given a 299-character message, C5 is 1.0; given 300 characters, C5 is 0.75.

### JDG-4 — Rubric items that take points away (−1 to 0 each)

| # | Item | Value | Checked by |
| --- | --- | --- | --- |
| P1 | **Banned phrase**, case-insensitive: "Interested in hearing more?", "Could that be useful for you?", "without more hours", "small tool" | −0.5 per phrase found, at most −1 | code |
| P2 | **AI-sounding words or phrasing**, e.g. "delve", "leverage", "streamline", "seamless", "game-changer", "revolutionize", "elevate", "unlock", "empower", "cutting-edge", "resonate", "I came across", "I hope this finds you well"; plus any the LLM flags | −0.25 per word or phrase, at most −1 | code list + LLM |
| P3 | **Lists features** | −0.5 for two features named, −1 for three or more | LLM |
| P5 | **Fabrication**: states a "fact" about the prospect that isn't in the profile or recent activity | −1 for an invented fact; −0.5 for an embellished real one | LLM, quoting the claim |

With default weights, P5's −1 can never outweigh C1–C4 (up to +4).

(P4, a near-duplicate penalty, was dropped: the drafts in a batch are for the same prospect, so they are expected to share the same detail and buyers.)

**Acceptance criteria**

- [x] Given a message containing "small tool" and "without more hours", then P1 is −1 and both phrases are named.
- [x] Given a message with five AI-sounding words, then P2 is −1, not −1.25.

### JDG-5 — Total score and weights

`score = Σ weightᵢ × valueᵢ` over C1–C5 and P1–P3, P5, rounded to 2 decimals.

With every weight at its default of 1, scores run from **−4** (every penalty at its worst and nothing earned) to **+5** (C1–C5 all at 1, no penalties). The playground MUST show the current possible range next to the scores (`−Σ penalty weights` to `+Σ positive weights`), since it changes with the weights.

A weight MUST be a number from 0 to 5, in steps of 0.1. Setting a weight to 0 turns that item off.

**Acceptance criteria**

- [x] Given default weights and a 295-character message with C1–C4 at 1 and no penalties, then the score is 5.
- [x] Given the same message with an invented detail (C1 0, P5 −1), then the score is 3.
- [x] Given C3's weight set to 2, then every draft's score changes by its C3 value, without a new LLM call.

### JDG-6 — Judge output and failures

`Judgement` MUST contain: `gate` (`null`, `G1`, `G2` or `G4`, with the reason); `length`; for each item its value, quote (where there is one) and one-sentence reason; the penalties found, with what matched; the judge's provider and model; and latency. It MUST NOT contain weights; `Score` adds them.

The LLM call MUST use structured output (JSON schema, as drafting does) with temperature 0. If the judge call fails or its output doesn't parse, every draft in that batch MUST still be shown, with "Not scored: <error>" (gated drafts keep their gate and score). Drafts that aren't scored are left out of the batch statistics; a failed judge MUST NOT count as any score. Judge again retries the whole batch.

**Acceptance criteria**

- [x] Given the judge model returns invalid JSON, then the playground shows every draft in the batch with "Not scored: <error>", and the batch statistics leave them out.

### JDG-7 — Playground: N drafts, scored, adjustable weights

The playground MUST add:

- A **Drafts** number input (default 3, range 1–5). **Generate** writes N drafts for the chosen prospect and campaign, in parallel, with the prompt in the editor, then judges them all in one call (JDG-1a).
- For each draft: the message, its character count, its score as a badge, and an expandable breakdown showing each item's value, weight, points and reason.
- For the batch: the mean, min and max score, and the possible range (JDG-5).
- A **Weights** panel listing every item (C1–C5, P1–P3, P5) with its weight and a **Reset to defaults** button. Changing a weight MUST re-score every draft on the page at once, in the browser, with no request to the server.
- A **Judge again** button that re-runs the judge on the drafts already shown, in one call, without writing new drafts.
- In compare mode (editor against the active version), both batches side by side, each with its mean, scored with the same weights.

Scoring MUST run only when the message type is `connection_request`. For other types the playground works as it does today, without scores.

Each draft counts against the existing limit of 20 test drafts a minute, so a run of N uses N. Judge calls (one per batch, including Judge again) count against a separate limit of 30 a minute.

Weights live only in the page. They are not stored, and they reset to the defaults on reload.

**Acceptance criteria**

- [x] Given an admin with a prospect chosen and the type `connection_request`, when they click Generate with Drafts = 3, then three drafts for that prospect appear, each with a score and breakdown, and the batch mean/min/max is shown.
- [x] Given drafts on the page, when the admin changes a weight, then all scores and the batch statistics update with no network request.
- [x] Given Drafts = 6, then the API returns 400.
- [x] Still writes nothing to the database and makes no Unipile call (PRM-6).

## 6. Invariants touched

- Drafts are never sent without a person's approval: unchanged. The judge only reads, and the playground writes nothing.

## 7. Design

### Data model

None. Nothing is stored.

### API

| Method | Route | Request | Response | Errors |
| --- | --- | --- | --- | --- |
| POST | `/api/admin/prompts/test` | existing body + `count?: 1–5` (default 1, for compatibility) + `judge?: boolean` | `{ drafts: [{ draft, judgement \| null, judgeError? }], recentPostsUsed, latencyMs }` | 400 bad count; 404 non-admin; 429 rate limit |
| POST | `/api/admin/prompts/judge` | `{ prospectId, messages: string[] (1–5) }` | `{ judgements: [{ judgement \| null, judgeError? }] }`, in the order of `messages` | 400; 404 non-admin; 429 |

The server returns judgements (values, not scores). The browser applies the weights with `scoreJudgement`. The test route checks the rate limit for `count` units before generating anything.

### Modules and UI

- `src/modules/ai/judge.ts` (new): rubric items and default weights, judge prompt, JSON schema, code checks, `judgeConnectionNotes`, `scoreJudgement`. The code checks and `scoreJudgement` MUST NOT import server-only modules, so the client component can import them.
- `src/modules/prompts/playground.ts`: `testDraftForProspect` takes `count` and `judge`, writes the drafts in parallel (`Promise.allSettled`, so one failed draft doesn't lose the others), then judges the drafts that were written in one call. New `judgeMessagesForProspect` for Judge again.
- `src/app/api/admin/prompts/judge/route.ts` (new).
- `src/components/admin/PromptPlayground.tsx`: Drafts input, score badges, breakdown, batch summary, Weights panel, Judge again.

### External providers

The judge uses the configured AI provider (`AIProviderImpl`) with temperature 0. A run of N makes N draft calls plus one judge call (two in compare mode, one per batch). A `JUDGE_MODEL` env var MAY pick a different model from the drafter, to reduce a model's bias toward its own writing. Demo mode: the judge returns only the code checks (gates, C5, P1, the P2 word list) and marks C1–C4, P3 and P5 "not judged in demo mode".

## 8. Tasks

- [x] `judge.ts`: code checks, `scoreJudgement`, default weights
- [x] Judge prompt and schema
- [x] `count` / `judge` in `testDraftForProspect` and the test route; new judge route
- [x] Playground UI, including the Weights panel
- [x] `scripts/test-connection-judge.ts`: gates, length bands, penalties and the scoring maths with default and changed weights (no LLM needed), plus a few hand-labelled good and bad notes run against the real judge
- [x] Update spec 004's playground notes and `product.md`

## 9. Open questions

1. ~~Exactly 300 characters~~: settled. Full length points need 288–299. Exactly 300 is allowed and gets 0.75.
2. ~~Weights vs. must-haves~~: settled. No must-haves and no caps. Each item has a value from −1 to 1 and an admin-adjustable weight (default 1), giving a −4 to +5 range by default.
3. ~~Fabrication~~: settled. Penalty P5 (−1 at most), never a gate.
4. ~~Batch variety~~: settled. A batch is N drafts for the same prospect and campaign. No near-duplicate penalty.
5. ~~Gated drafts~~: settled. A gated draft (over 300 characters, empty, or a leftover placeholder) scores the minimum for the current weights (−4 by default), and the LLM isn't called.
6. ~~"Drafts only, never send"~~: settled. Not scored. This is an evaluation tool that never sends anything, and the app already never sends a draft without a person's approval.
7. ~~Max N~~: settled. 1–5 drafts per run, 3 by default.

## 10. Changelog

- 2026-12-17 — Draft created.
- 2026-12-17 — Settled questions 1–3: top length band is 288–299; C1–C4 stay weighted, with no caps; fabrication is a penalty, not a gate.
- 2026-12-17 — Replaced the 0–1 weighted score with a value from −1 to 1 per item and admin-adjustable weights (default 1; range −4 to +5). A batch is N drafts for one prospect; dropped the near-duplicate penalty. Added the Weights panel, Judge again and the judge route.
- 2026-12-17 — Settled question 5: gated drafts score the minimum for the current weights.
- 2026-12-17 — Made it explicit that this is an admin evaluation tool only, with no change to real drafting. Settled question 6: "never send" is not scored.
- 2026-12-17 — Settled question 7: at most 5 drafts per run. All open questions settled.
- 2026-12-17 — The judge takes the whole batch in one call (JDG-1a): `judgeConnectionNote` became `judgeConnectionNotes`, returning one result per draft in order.
- 2026-12-17 — Approved.
- 2026-12-17 — Implemented. Checks: `npm run test:connection-judge` (offline, stubbed judge; `JUDGE_LIVE=1` adds a live run, not yet run), `npm run test:system-prompts`, and a manual run of the playground against a mock AI server.
