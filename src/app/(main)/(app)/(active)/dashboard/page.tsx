import Link from "next/link";
import { Banner } from "@/components/Banner";
import { Button } from "@/components/Button";
import { ActivityFeed } from "@/components/dashboard/ActivityFeed";
import { CampaignOverview } from "@/components/dashboard/CampaignOverview";
import { KpiGrid } from "@/components/dashboard/KpiGrid";
import { IconCalendar, IconPlus } from "@/components/icons";
import { PageHeader } from "@/components/PageHeader";
import {
  DATABASE_UNREACHABLE_MESSAGE,
  isPrismaUnavailable,
} from "@/lib/db-errors";
import { requireUser } from "@/lib/session";
import {
  getCampaignPerformance,
  getDashboardStats,
  listRecentActivity,
} from "@/modules/analytics/service";
import {
  getLinkedInConnection,
  listConnections,
} from "@/modules/integrations/service";
import styles from "./dashboard.module.css";

export default async function DashboardPage() {
  const user = await requireUser();

  let stats: Awaited<ReturnType<typeof getDashboardStats>> | null = null;
  let campaigns: Awaited<ReturnType<typeof getCampaignPerformance>> = [];
  let activity: Awaited<ReturnType<typeof listRecentActivity>> = [];
  let connections: Awaited<ReturnType<typeof listConnections>> = [];
  let linkedin: Awaited<ReturnType<typeof getLinkedInConnection>> | null =
    null;
  let loadError: string | null = null;

  try {
    [stats, campaigns, activity, connections, linkedin] = await Promise.all([
      getDashboardStats(user.id),
      getCampaignPerformance(user.id),
      listRecentActivity(user.id, 12),
      listConnections(user.id),
      getLinkedInConnection(user.id),
    ]);
  } catch (error) {
    if (isPrismaUnavailable(error)) {
      loadError = DATABASE_UNREACHABLE_MESSAGE;
    } else {
      throw error;
    }
  }

  const demo = connections.find((item) => item.provider === "demo");
  const todayLabel = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date());

  return (
    <>
      <PageHeader
        kicker="Dashboard"
        title={`Welcome back, ${user.name}`}
        description="Prospect Ninja helps you discover LinkedIn prospects, generate AI outreach, and send only after human approval."
        meta={
          <span className={styles.dateMeta}>
            <IconCalendar size={14} />
            {todayLabel}
          </span>
        }
        actions={
          <Link href="/targeting/new">
            <Button>
              <IconPlus size={16} />
              Create campaign
            </Button>
          </Link>
        }
      />

      {loadError ? <Banner tone="error">{loadError}</Banner> : null}

      {!linkedin || linkedin.live ? null : linkedin.status === "needs_reconnect" ? (
        <Banner tone="warn">
          Your LinkedIn session expired, so sends are paused.{" "}
          <Link href="/connect-linkedin">Reconnect LinkedIn</Link>
        </Banner>
      ) : !demo ? (
        <Banner tone="warn">
          LinkedIn isn&apos;t linked, so sends are simulated and nothing is
          delivered. <Link href="/connect-linkedin">Connect LinkedIn</Link>
        </Banner>
      ) : null}

      <KpiGrid stats={stats} />

      <CampaignOverview campaigns={campaigns} loadError={loadError} />

      <ActivityFeed items={activity} />
    </>
  );
}
