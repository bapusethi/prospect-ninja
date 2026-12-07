import { notFound } from "next/navigation";
import { Badge } from "@/components/Badge";
import { Card } from "@/components/Card";
import { CampaignForm } from "@/components/CampaignForm";
import { DiscoverButton } from "@/components/DiscoverButton";
import { PageHeader } from "@/components/PageHeader";
import { requireUser } from "@/lib/session";
import { getCampaign } from "@/modules/campaigns/service";
import { getEvaluationSummary } from "@/modules/prospects/service";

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
  const evaluations = await getEvaluationSummary(user.id, campaign.id);

  return (
    <>
      <PageHeader
        kicker="Campaign"
        title={campaign.name}
        description={
          campaign.description ||
          "Edit the ICP or pull today's sample prospects (capped at 15)."
        }
        actions={
          <>
            <Badge status={campaign.isActive ? "active" : "paused"} />
            <DiscoverButton campaignId={campaign.id} />
          </>
        }
      />
      <Card>
        <h2 style={{ marginTop: 0 }}>AI match scoring today</h2>
        <p style={{ color: "var(--muted)" }}>
          Each LinkedIn result is scored 1–100 against this campaign. People
          scoring {evaluations.minMatchScore} or more become prospects; the rest
          are kept for reference.
        </p>
        <table>
          <tbody>
            <tr><td>Scored today</td><td>{evaluations.today.evaluated}</td></tr>
            <tr><td>Added as prospects</td><td>{evaluations.today.added}</td></tr>
            <tr><td>Below {evaluations.minMatchScore}</td><td>{evaluations.today.belowThreshold}</td></tr>
            <tr><td>Excluded before scoring</td><td>{evaluations.today.excluded}</td></tr>
            <tr><td>Qualified, waiting for tomorrow&apos;s quota</td><td>{evaluations.backlog}</td></tr>
            <tr>
              <td>AI calls / tokens (in · out)</td>
              <td>
                {evaluations.today.aiCalls} / {evaluations.today.inputTokens} ·{" "}
                {evaluations.today.outputTokens}
              </td>
            </tr>
          </tbody>
        </table>
      </Card>
      <Card>
        <CampaignForm
          campaignId={campaign.id}
          initial={{
            name: campaign.name,
            description: campaign.description,
            isActive: campaign.isActive,
            dailyDiscoverLimit: campaign.dailyDiscoverLimit,
            minMatchScore: campaign.minMatchScore,
            icp: campaign.icp,
          }}
        />
      </Card>
    </>
  );
}
