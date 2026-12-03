import prisma from "../../../../../prisma";
import { createHandler } from "@premieroctet/next-admin/appHandler";
import options from "../../../../../nextAdminOptions";
import { getAdminAccess } from "@/lib/admin";

const { run } = createHandler({
  apiBasePath: "/api/admin",
  prisma,
  options
});

// Next types the optional catch-all as `nextadmin?: string[]`; next-admin's
// handler expects it always set, so default it to [] for /api/admin itself.
async function handler(
  req: Request,
  context: { params: Promise<{ nextadmin?: string[] }> },
) {
  // Only signed-in users listed in ADMIN_EMAILS may read or change data here.
  const { user, isAdmin } = await getAdminAccess();
  if (!user) {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isAdmin) {
    return Response.json({ error: "Not found." }, { status: 404 });
  }
  const params = await context.params;
  return run(req, {
    params: Promise.resolve({ nextadmin: params.nextadmin ?? [] }),
  });
}

export { handler as DELETE, handler as GET, handler as POST };
