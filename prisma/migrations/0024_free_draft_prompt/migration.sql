-- Spec 011, FLA-3: Non-premium users get their own draft prompt. Version 1 is a
-- copy of the prompt in use now, admins' edits included, with a limit of 200
-- characters. With no active prompt nothing is added: the one in code is used.
INSERT INTO "SystemPromptVersion" ("id", "key", "version", "content", "note")
SELECT 'seed_outreach_draft_free_v1', 'outreach_draft_free', 1,
  replace(replace(replace(v."content", '{{NOTE_LIMIT}}', '200'), '300 characters', '200 characters'), '300-character', '200-character')
    || $prompt$

LENGTH. The message must be 200 characters or fewer, counting every letter, space, punctuation mark and line break. This replaces any other length limit or target above. Aim for 180 to 199. If everything doesn't fit, keep one specific detail about the prospect, what the sender offers and one short question, and cut the rest.$prompt$,
  'Copy of the Premium prompt v' || v."version" || ' with a 200-character limit'
FROM "ActiveSystemPrompt" a
JOIN "SystemPromptVersion" v ON v."id" = a."versionId"
WHERE a."key" = 'outreach_draft';

INSERT INTO "ActiveSystemPrompt" ("key", "versionId")
SELECT "key", "id" FROM "SystemPromptVersion" WHERE "id" = 'seed_outreach_draft_free_v1';
