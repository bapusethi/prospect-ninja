import { MainLayout } from "@premieroctet/next-admin/adapters/next";
import { getMainLayoutProps } from "@premieroctet/next-admin/appRouter";
import { notFound, redirect } from "next/navigation";
import options from "../../../../../nextAdminOptions";
import { getAdminAccess } from "@/lib/admin";
import { getAiProvider } from "@/modules/ai";
import { listVersions, PROMPT_KEYS } from "@/modules/prompts/service";
import { PromptPlayground } from "@/components/admin/PromptPlayground";

export const dynamic = "force-dynamic";

/**
 * Spec 004, PRM-5: edit the draft system prompt, test it on a real prospect
 * without saving, then save it as a new version and/or make it active.
 * A static segment, so it wins over the [[...nextadmin]] catch-all.
 */
export default async function PromptPlaygroundPage({
  searchParams,
}: {
  searchParams: Promise<{ for?: string }>;
}) {
  const { user, isAdmin } = await getAdminAccess();
  if (!user) {
    redirect("/login?callbackUrl=/admin/prompts");
  }
  if (!isAdmin) {
    notFound();
  }

  // Each LinkedIn type has its own prompt (spec 011, FLA-3).
  const forPremium = (await searchParams).for !== "non-premium";
  const promptKey = forPremium ? PROMPT_KEYS.outreachDraft : PROMPT_KEYS.outreachDraftFree;
  const [layoutProps, list] = await Promise.all([
    getMainLayoutProps({ basePath: "/admin", apiBasePath: "/api/admin", options }),
    listVersions(promptKey),
  ]);
  const provider = getAiProvider();

  return (
    <MainLayout {...layoutProps}>
      <PromptPlayground
        promptKey={promptKey}
        forPremium={forPremium}
        initialVersions={list.versions.map((version) => ({
          ...version,
          createdAt: version.createdAt.toISOString(),
        }))}
        initialActiveVersionId={list.activeVersionId}
        provider={{ id: provider.id, label: provider.label, model: provider.model, demo: provider.id === "demo" }}
      />
    </MainLayout>
  );
}
