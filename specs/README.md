# Specs

Prospect Ninja uses **spec-driven development**: the spec is the source of truth, and code follows it.

## Layout

| File | Purpose |
| --- | --- |
| [`product.md`](./product.md) | Baseline spec of the product **as built today**. Every requirement has a stable ID (`CAMP-3`, `SEND-2`, …). |
| [`_template.md`](./_template.md) | Template for a new feature spec. |
| `NNN-short-name.md` | One file per feature or change, numbered in order (`001-follow-up-sequences.md`). |

## Workflow

1. **Specify.** Copy `_template.md` to `specs/NNN-short-name.md`. Fill in the problem, the requirements (each with acceptance criteria), and what is out of scope. Set `Status: Draft`.
2. **Review.** Settle the open questions. Set `Status: Approved`. No code is written against a `Draft` spec.
3. **Plan.** Fill in the *Design* and *Tasks* sections: data model changes, API routes, modules touched, migrations.
4. **Implement.** One PR per spec where possible. Reference requirement IDs in commit messages and PR descriptions (`Implements FUS-1, FUS-2`).
5. **Verify.** Each acceptance criterion maps to a test script (`scripts/test-*.ts`) or a written manual check. Tick them off in the spec.
6. **Fold back.** When the feature ships, set `Status: Implemented` and update `product.md` so the baseline still describes the real system.

## Rules

- Requirement IDs never change and are never reused. Removed requirements are struck through with a note.
- Use **MUST** / **SHOULD** / **MAY** for normative statements.
- If code and spec disagree, that is a bug in one of them. Decide which, and fix it in the same PR.
- Changes to anything under *Invariants* in `product.md` need an explicit spec that says why.
