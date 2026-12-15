import { NextResponse } from "next/server";
import { fromUnknownError } from "@/lib/http";
import { getApiUser } from "@/lib/session";
import { getLinkedInConnection } from "@/modules/integrations/service";
import { disconnectUnipile } from "@/modules/integrations/unipileAuth";

/** The user's LinkedIn (Unipile) link status. Polled by /connect-linkedin after the redirect. */
export async function GET() {
  const { user, response } = await getApiUser({ allowOnHold: true });
  if (!user) {
    return response;
  }
  return NextResponse.json({ connection: await getLinkedInConnection(user.id) });
}

export async function DELETE() {
  const { user, response } = await getApiUser({ allowOnHold: true });
  if (!user) {
    return response;
  }
  try {
    await disconnectUnipile(user.id);
    return NextResponse.json({ connection: await getLinkedInConnection(user.id) });
  } catch (error) {
    return fromUnknownError(error);
  }
}
