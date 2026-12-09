import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin";
import { fromUnknownError } from "@/lib/http";
import {
  createVersion,
  listVersions,
  PROMPT_KEYS,
  promptKeySchema,
} from "@/modules/prompts/service";

/** Spec 004: list the versions of a prompt (GET) and save a new one (POST). */

export async function GET(request: Request) {
  const { user, response } = await requireAdminApi();
  if (!user) {
    return response;
  }
  try {
    const key = promptKeySchema.parse(
      new URL(request.url).searchParams.get("key") ?? PROMPT_KEYS.outreachDraft,
    );
    return NextResponse.json(await listVersions(key));
  } catch (error) {
    return fromUnknownError(error);
  }
}

export async function POST(request: Request) {
  const { user, response } = await requireAdminApi();
  if (!user) {
    return response;
  }
  try {
    const body = await request.json().catch(() => ({}));
    const version = await createVersion(body, user.id);
    return NextResponse.json({ version }, { status: 201 });
  } catch (error) {
    return fromUnknownError(error);
  }
}
