"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Select } from "@/components/Field";
import { NO_CAMPAIGN, NO_CAMPAIGN_LABEL } from "@/modules/inbox/constants";

/** Filters the inbox by campaign, keeping the open tab. */
export function InboxCampaignFilter({
  campaigns,
  value,
}: {
  campaigns: { id: string; name: string }[];
  value: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();

  return (
    <Select
      value={value}
      aria-label="Filter by campaign"
      onChange={(event) => {
        const query = new URLSearchParams(searchParams);
        if (event.target.value) {
          query.set("campaignId", event.target.value);
        } else {
          query.delete("campaignId");
        }
        const search = query.toString();
        router.push(search ? `/inbox?${search}` : "/inbox");
      }}
    >
      <option value="">All campaigns</option>
      <option value={NO_CAMPAIGN}>{NO_CAMPAIGN_LABEL}</option>
      {campaigns.map((campaign) => (
        <option key={campaign.id} value={campaign.id}>
          {campaign.name}
        </option>
      ))}
    </Select>
  );
}
