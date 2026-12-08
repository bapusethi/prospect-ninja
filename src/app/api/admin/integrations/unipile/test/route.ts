import { NextResponse } from "next/server";
import { getAdminAccess } from "@/lib/admin";
import { testUnipileConnection } from "@/modules/integrations/unipileTest";

/** Admin only: checks one Unipile IntegrationConnection against Unipile. Read-only. */
export async function POST(request: Request) {
  const { user, isAdmin } = await getAdminAccess();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isAdmin) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  let body: { connectionId?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    // Treated as a missing connectionId below.
  }
  if (typeof body.connectionId !== "string" || !body.connectionId) {
    return NextResponse.json({ error: "connectionId is required." }, { status: 400 });
  }

  return NextResponse.json(await testUnipileConnection(body.connectionId));
}
