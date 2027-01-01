import { serve } from "inngest/next";
import { inngest } from "@/inngest/client";
import { billingFunctions } from "@/inngest/functions/billing";
import { inboxFunctions } from "@/inngest/functions/classifyInbox";
import { discoverFunctions } from "@/inngest/functions/discover";
import { draftFunctions } from "@/inngest/functions/generateDrafts";
import { sendFunctions } from "@/inngest/functions/send";

// Inngest calls this endpoint to run functions. Requests are verified with
// INNGEST_SIGNING_KEY in production; no session auth applies here.

// Each step runs in one request. Campaign discovery (search + post checks +
// AI scoring) can take minutes, so lift Vercel's default timeout, which
// otherwise ends the request with a 504 before the step finishes.
export const maxDuration = 300;

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [...discoverFunctions, ...draftFunctions, ...billingFunctions, ...sendFunctions, ...inboxFunctions],
});
