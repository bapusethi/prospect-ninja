import Link from "next/link";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { IconBuilding, IconLinkedIn, IconSearch, IconUsers } from "@/components/icons";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/Badge";
import { ProspectDeleteButton } from "@/components/ProspectDeleteButton";
import { ProspectDiscoveryBar } from "@/components/ProspectDiscoveryBar";
import {
  ProspectBulkDeleteBar,
  ProspectSelectAll,
  ProspectSelectRow,
  ProspectSelectionProvider,
} from "@/components/ProspectSelection";
import { formatDateShort } from "@/lib/dates";
import { requireUser } from "@/lib/session";
import { getUserPlanLimits } from "@/modules/billing/plans";
import { listCampaigns } from "@/modules/campaigns/service";
import { SEND_STATE_LABEL, type SendFields, sendState } from "@/modules/limits/invitationText";
import { GENERATION_STATUS, MESSAGE_STATUS, isContactedStatus } from "@/modules/outreach/constants";
import { listProspects } from "@/modules/prospects/service";
import styles from "./prospects.module.css";

type ListParams = { campaignId?: string; q?: string };

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0][0], parts[parts.length - 1][0]] : [parts[0]?.[0] ?? "?"];
  return letters.join("").toUpperCase();
}

/** One pill per row: contacted, otherwise where the draft is. */
function prospectStatus(message?: (SendFields & { status: string; generationStatus: string | null }) | null): {
  key: string;
  label: string;
} {
  if (!message) {
    return { key: "new", label: "New prospect" };
  }
  if (isContactedStatus(message.status)) {
    return { key: "sent", label: "Contacted" };
  }
  if (message.status === MESSAGE_STATUS.approved) {
    const state = sendState(message);
    if (state === "sending" || state === "waiting") {
      return { key: state, label: SEND_STATE_LABEL[state] };
    }
    return { key: "approved", label: "Approved" };
  }
  if (message.status === MESSAGE_STATUS.failed) {
    return { key: "failed", label: "Send failed" };
  }
  if (message.status === MESSAGE_STATUS.rejected) {
    return { key: "rejected", label: "Rejected" };
  }
  if (message.generationStatus === GENERATION_STATUS.failed) {
    return { key: "failed", label: "Draft failed" };
  }
  if (message.generationStatus === GENERATION_STATUS.pending) {
    return { key: "pending_review", label: "Drafting…" };
  }
  return { key: "pending_review", label: "Draft ready" };
}

function pageHref(params: ListParams, page: number): string {
  const query = new URLSearchParams();
  for (const key of ["q", "campaignId"] as const) {
    if (params[key]) {
      query.set(key, params[key]);
    }
  }
  query.set("page", String(page));
  return `/prospects?${query.toString()}`;
}

export default async function ProspectsPage({
  searchParams,
}: {
  searchParams: Promise<{
    campaignId?: string;
    q?: string;
    page?: string;
  }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const page = params.page ? Number(params.page) : 1;
  const [campaigns, listed, { prospectsPerCampaignPerDay }] = await Promise.all([
    listCampaigns(user.id),
    listProspects(user.id, {
      campaignId: params.campaignId,
      q: params.q,
      page,
    }),
    getUserPlanLimits(user.id),
  ]);
  const deletableIds = listed.prospects
    .filter((prospect) => !isContactedStatus(prospect.messages[0]?.status))
    .map((prospect) => prospect.id);

  return (
    <ProspectSelectionProvider selectableIds={deletableIds}>
      <PageHeader
        kicker="Discovery"
        title="Prospects"
        description={`Up to ${prospectsPerCampaignPerDay} new prospects per campaign per day. Delete a prospect you don't want to free its slot and discover another today.`}
      />
      <Card>
        <ProspectDiscoveryBar
          campaigns={campaigns.map((campaign) => ({
            id: campaign.id,
            name: campaign.name,
            isActive: campaign.isActive,
          }))}
          selectedCampaignId={params.campaignId}
        />
      </Card>
      <form method="get" className={styles.toolbar}>
        <label className={styles.search}>
          <IconSearch size={16} />
          <input
            name="q"
            defaultValue={params.q}
            placeholder="Search name, company, title or industry…"
            aria-label="Search prospects"
          />
        </label>
        <select
          name="campaignId"
          defaultValue={params.campaignId ?? ""}
          aria-label="Campaign"
          className={styles.control}
        >
          <option value="">All campaigns</option>
          {campaigns.map((campaign) => (
            <option key={campaign.id} value={campaign.id}>
              {campaign.name}
            </option>
          ))}
        </select>
        <Button type="submit" variant="secondary">
          Apply filters
        </Button>
      </form>
      <div className={styles.summary}>
        <p>
          {listed.total} prospect{listed.total === 1 ? "" : "s"}
        </p>
        <ProspectBulkDeleteBar className={styles.bulkBar} />
      </div>
      {listed.prospects.length === 0 ? (
        <Card>
          <EmptyState
            icon={<IconUsers size={22} />}
            title="No prospects yet"
            description="Select an active campaign and run discovery. Results are saved to PostgreSQL."
            action={
              <Link href="/targeting">
                <Button>Go to campaigns</Button>
              </Link>
            }
          />
        </Card>
      ) : (
        <div className={styles.tableCard}>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.checkCell}>
                    <ProspectSelectAll />
                  </th>
                  <th>Name</th>
                  <th>Company</th>
                  <th>Industry</th>
                  <th>Contact</th>
                  <th>Created</th>
                  <th>Status</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {listed.prospects.map((prospect) => {
                  const status = prospectStatus(prospect.messages[0]);
                  const contacted = isContactedStatus(prospect.messages[0]?.status);
                  return (
                    <tr key={prospect.id}>
                      <td className={styles.checkCell}>
                        {contacted ? null : (
                          <ProspectSelectRow id={prospect.id} name={prospect.fullName} />
                        )}
                      </td>
                      <td>
                        <div className={styles.person}>
                          <span className={styles.avatar}>{initials(prospect.fullName)}</span>
                          <span className={styles.personText}>
                            <span className={styles.personName}>
                              {prospect.fullName}
                              {prospect.isDemo ? <span className={styles.demo}>Demo</span> : null}
                            </span>
                            <span className={styles.personTitle}>
                              {prospect.jobTitle ?? prospect.headline ?? "—"}
                            </span>
                          </span>
                        </div>
                      </td>
                      <td>
                        {prospect.companyName ? (
                          <span className={styles.company}>
                            <IconBuilding size={16} />
                            {prospect.companyName}
                          </span>
                        ) : (
                          <span className={styles.muted}>—</span>
                        )}
                      </td>
                      <td className={styles.muted}>{prospect.industry ?? "—"}</td>
                      <td>
                        <a
                          href={prospect.linkedinUrl}
                          target="_blank"
                          rel="noreferrer"
                          className={styles.iconLink}
                          title="Open LinkedIn profile"
                          aria-label={`Open ${prospect.fullName}'s LinkedIn profile`}
                        >
                          <IconLinkedIn size={18} />
                        </a>
                      </td>
                      <td className={`${styles.muted} ${styles.date}`}>
                        {formatDateShort(prospect.discoveredAt)}
                      </td>
                      <td>
                        <Badge status={status.key}>{status.label}</Badge>
                      </td>
                      <td className={styles.actionCell}>
                        {contacted ? null : (
                          <ProspectDeleteButton prospectId={prospect.id} iconOnly />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {listed.pageCount > 1 ? (
            <div className={styles.footer}>
              <span>
                Page {listed.page} of {listed.pageCount}
              </span>
              <span className={styles.pager}>
                {page > 1 ? <Link href={pageHref(params, page - 1)}>Previous</Link> : null}
                {page < listed.pageCount ? <Link href={pageHref(params, page + 1)}>Next</Link> : null}
              </span>
            </div>
          ) : null}
        </div>
      )}
    </ProspectSelectionProvider>
  );
}
