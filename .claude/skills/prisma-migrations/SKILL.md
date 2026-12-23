---
name: prisma-migrations
description: Rules for changing prisma/schema.prisma and writing migrations in prisma/migrations. Use before adding or changing a model, column, key or index, or writing a migration.
---

# Prisma schema changes and migrations

## Every table has an `id` key

Every model's key is:

```prisma
id String @id @default(cuid())
```

- A field that links to another table (`userId`, `accountId`, …) is never the `@id`. That includes one-row-per-user tables: make the link `@unique` instead.
- Tables keyed on several columns get `id` plus `@@unique([a, b])`, not `@@id`.
- **Why:** the admin (next-admin, `/admin`) needs a key it can find. It ignores fields that link to another table, then assumes the key is `id`, and the model's list page fails with `Unknown argument 'id'`. That happened to `UserBilling` (fixed in `0022_user_billing_id`).
- Existing exception: `ActiveSystemPrompt` is keyed on `key`. Don't copy it.
- If a model's rows are merged into another object (like `BillingRow` in `src/modules/billing/state.ts`), leave its `id` out so it doesn't overwrite the other object's `id`.

## Writing the migration

1. Edit `prisma/schema.prisma`, then run `npx prisma format` and `npx prisma generate`. Generating also refreshes the admin schema.
2. Get Prisma's SQL, then save it as `prisma/migrations/NNNN_snake_case_name/migration.sql`, numbered after the latest one:
   ```sh
   git show origin/main:prisma/schema.prisma > /tmp/old.prisma
   npx prisma migrate diff --from-schema-datamodel /tmp/old.prisma \
     --to-schema-datamodel prisma/schema.prisma --script
   ```
3. Edit the SQL by hand when the table may already have rows:
   - A new required column needs values first: add it as nullable, fill it with `UPDATE` (`gen_random_uuid()::text` for ids), then `SET NOT NULL`.
   - Leave no database default where Prisma sets the value (`@default(cuid())`), or the database won't match the schema.
   - Fill or move existing data in the same migration (see `0021_sending_limits`).
4. Start each file with a short comment saying what changes and why.

## Testing

- **Never run `prisma migrate` with `.env.local` loaded** (`npm run db:migrate`, `db:deploy`). It points to a hosted database. Production gets migrations on deploy.
- Test on a throwaway local Postgres (`docker compose up -d`, or Homebrew `postgresql@16` with `initdb` and `pg_ctl` on a spare port):
  1. Apply the migrations from before yours: move your folder out, then `npx prisma migrate deploy`.
  2. Insert rows into the tables you change, so the migration runs on real data.
  3. Put your folder back, run `npx prisma migrate deploy`, and check the rows.
  4. Run `npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma`. It should show nothing for your tables.
  5. Run `npx tsc --noEmit -p .` and `npx vitest run` with `DATABASE_URL` set to that database.
