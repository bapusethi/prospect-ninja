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
export default async function PromptPlaygroundPage() {
  const { user, isAdmin } = await getAdminAccess();
  if (!user) {
    redirect("/login?callbackUrl=/admin/prompts");
  }
  if (!isAdmin) {
    notFound();
  }

  const [layoutProps, list] = await Promise.all([
    getMainLayoutProps({ basePath: "/admin", apiBasePath: "/api/admin", options }),
    listVersions(PROMPT_KEYS.outreachDraft),
  ]);
  const provider = getAiProvider();

  return (
    <MainLayout {...layoutProps}>
      <PromptPlayground
        promptKey={PROMPT_KEYS.outreachDraft}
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
