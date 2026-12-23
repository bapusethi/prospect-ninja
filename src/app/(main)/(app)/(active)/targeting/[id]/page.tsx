import { notFound } from "next/navigation";
import { Badge } from "@/components/Badge";
import { Card } from "@/components/Card";
import { CampaignForm } from "@/components/CampaignForm";
import { DiscoverButton } from "@/components/DiscoverButton";
import { PageHeader } from "@/components/PageHeader";
import { requireUser } from "@/lib/session";
import { campaignProspectLimit, getUserPlanLimits } from "@/modules/billing/plans";
import { getCampaign } from "@/modules/campaigns/service";

export default async function CampaignDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const campaign = await getCampaign(user.id, id);
  if (!campaign) {
    notFound();
  }
  const dailyLimit = campaignProspectLimit(campaign.dailyDiscoverLimit, await getUserPlanLimits(user.id));

  return (
    <>
      <PageHeader
        kicker="Campaign"
        title={campaign.name}
        description={
          campaign.description ||
          `Edit the ICP or pull today's sample prospects (capped at ${dailyLimit}).`
        }
        actions={
          <DiscoverButton campaignId={campaign.id}>
            <Badge status={campaign.isActive ? "active" : "paused"} />
          </DiscoverButton>
        }
      />
      <Card>
        <CampaignForm
          campaignId={campaign.id}
          dailyLimit={dailyLimit}
          initial={{
            name: campaign.name,
            description: campaign.description,
            isActive: campaign.isActive,
            icp: campaign.icp,
          }}
        />
      </Card>
    </>
  );
}
