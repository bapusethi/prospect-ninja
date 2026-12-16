import { Badge } from "@/components/Badge";
import { Banner } from "@/components/Banner";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { KpiGrid } from "@/components/dashboard/KpiGrid";
import { Field, TextInput } from "@/components/Field";
import {
  IconBuilding,
  IconChart,
  IconHistory,
  IconLayoutDashboard,
  IconLinkedIn,
  IconListChecks,
  IconMegaphone,
  IconMessage,
  IconNinjaMark,
  IconPanelLeft,
  IconPlus,
  IconSearch,
  IconSettings,
  IconTrash,
  IconUsers,
} from "@/components/icons";
import { PageHeader } from "@/components/PageHeader";
import nav from "@/components/AppNav.module.css";
import list from "@/app/(main)/(app)/(active)/prospects/prospects.module.css";
import type { DashboardStats } from "@/modules/analytics/service";
import styles from "./ThemePreview.module.css";

const STATS: DashboardStats = {
  campaignCount: 3,
  prospectCount: 128,
  pendingApproval: 6,
  approved: 14,
  demoRecorded: 0,
  sent: 42,
  invitationsSent: 9,
  failed: 1,
  discoveredToday: 15,
  discoveredYesterday: 12,
  aiMessagesGenerated: 61,
};

const PEOPLE = [
  { name: "Emma Wilson", title: "VP of Sales", company: "Brightpath", industry: "SaaS", status: ["new", "New prospect"] },
  { name: "James Chen", title: "Co-founder & CEO", company: "Orbitwise", industry: "Fintech", status: ["sent", "Contacted"] },
  { name: "Sofia Patel", title: "Head of Growth", company: "Paynest", industry: "Fintech", status: ["pending_review", "Draft ready"] },
  { name: "Oliver Brooks", title: "Founder", company: "Cloudspring", industry: "Climate", status: ["failed", "Send failed"] },
] as const;

const LINKS = [
  { label: "Dashboard", Icon: IconLayoutDashboard, active: true },
  { label: "Campaigns", Icon: IconMegaphone },
  { label: "Prospects", Icon: IconUsers },
  { label: "Draft Queue", Icon: IconListChecks, badge: 6 },
  { label: "Inbox", Icon: IconMessage },
];

const INSIGHTS = [
  { label: "Analytics", Icon: IconChart },
  { label: "Activity History", Icon: IconHistory },
  { label: "Settings", Icon: IconSettings },
];

function initials(name: string) {
  const parts = name.split(" ");
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** A static copy of the app shell and its main components, for /theme-preview. */
export function MockApp() {
  return (
    <div className={styles.app}>
      <aside className={`${nav.sidebar} ${styles.sidebar}`}>
        <div className={nav.brandRow}>
          <span className={nav.brand}>
            <IconNinjaMark size={26} />
            <span className={nav.brandName}>
              Prospect Ninja<span className={nav.brandDot}>.</span>
            </span>
          </span>
        </div>
        <nav className={nav.nav}>
          <div className={nav.sectionLabel}>Workspace</div>
          {LINKS.map(({ label, Icon, active, badge }) => (
            <span key={label} className={`${nav.link} ${active ? nav.active : ""}`}>
              <span className={nav.linkIcon}>
                <Icon size={18} />
              </span>
              <span className={nav.linkLabel}>{label}</span>
              {badge ? <span className={nav.linkBadge}>{badge}</span> : null}
            </span>
          ))}
          <div className={nav.sectionLabel}>Insights</div>
          {INSIGHTS.map(({ label, Icon }) => (
            <span key={label} className={nav.link}>
              <span className={nav.linkIcon}>
                <Icon size={18} />
              </span>
              <span className={nav.linkLabel}>{label}</span>
            </span>
          ))}
        </nav>
        <div className={nav.user}>
          <div className={nav.userMeta}>
            <span className={nav.avatar}>A</span>
            <span className={nav.userText}>
              <span className={nav.userEmail}>alex@acme.example</span>
              <span className={nav.userRole}>Signed in</span>
            </span>
          </div>
        </div>
      </aside>

      <div className={styles.main}>
        <header className={`${nav.topbar} ${styles.topbar}`}>
          <div className={nav.crumbs}>
            <span className={nav.topbarToggle}>
              <IconPanelLeft size={16} />
            </span>
            <span className={nav.topbarDivider} />
            <span className={nav.crumbMuted}>Workspace</span>
            <span className={nav.crumbSep}>/</span>
            <span>Dashboard</span>
          </div>
          <span className={nav.topbarRight}>
            <span className={nav.statusDot} />
            Your outreach workspace
          </span>
        </header>

        <div className={styles.content}>
          <PageHeader
            kicker="Dashboard"
            title="Welcome back, Alex"
            description="Discover LinkedIn prospects, draft AI outreach, and send only after approval."
            actions={
              <>
                <Button variant="secondary">Import CSV</Button>
                <Button>
                  <IconPlus size={16} />
                  Create campaign
                </Button>
              </>
            }
          />

          <Banner tone="info">Your free period ends in 5 days. Add a card to keep campaigns running.</Banner>

          <KpiGrid stats={STATS} />

          <div className={list.toolbar}>
            <label className={list.search}>
              <IconSearch size={16} />
              <input placeholder="Search name, company, title or industry…" readOnly />
            </label>
            <select className={list.control} defaultValue="">
              <option value="">All campaigns</option>
            </select>
            <Button variant="secondary">Apply filters</Button>
          </div>

          <div className={list.tableCard}>
            <div className={list.tableWrap}>
              <table className={list.table}>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Company</th>
                    <th>Industry</th>
                    <th>Contact</th>
                    <th>Status</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {PEOPLE.map((person) => (
                    <tr key={person.name}>
                      <td>
                        <div className={list.person}>
                          <span className={list.avatar}>{initials(person.name)}</span>
                          <span className={list.personText}>
                            <span className={list.personName}>{person.name}</span>
                            <span className={list.personTitle}>{person.title}</span>
                          </span>
                        </div>
                      </td>
                      <td>
                        <span className={list.company}>
                          <IconBuilding size={16} />
                          {person.company}
                        </span>
                      </td>
                      <td className={list.muted}>{person.industry}</td>
                      <td>
                        <span className={list.iconLink}>
                          <IconLinkedIn size={18} />
                        </span>
                      </td>
                      <td>
                        <Badge status={person.status[0]}>{person.status[1]}</Badge>
                      </td>
                      <td className={list.actionCell}>
                        <span className={styles.trash}>
                          <IconTrash size={18} />
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className={styles.twoCol}>
            <Card>
              <h2 className={styles.cardTitle}>Campaign</h2>
              <Field label="Name">
                <TextInput defaultValue="Fintech founders" />
              </Field>
              <Field label="Product or service" hint="Used to personalise every draft.">
                <TextInput placeholder="What do you sell?" />
              </Field>
              <div className={styles.buttons}>
                <Button>Save campaign</Button>
                <Button variant="secondary">Cancel</Button>
                <Button variant="ghost">Preview</Button>
                <Button variant="danger">Delete</Button>
              </div>
            </Card>
            <Card>
              <h2 className={styles.cardTitle}>Messages and alerts</h2>
              <div className={styles.badges}>
                <Badge status="new">New prospect</Badge>
                <Badge status="pending_review">Draft ready</Badge>
                <Badge status="approved">Approved</Badge>
                <Badge status="demo">Demo</Badge>
                <Badge status="failed">Failed</Badge>
              </div>
              <Banner tone="warn">Your LinkedIn session expired, so sends are paused.</Banner>
              <Banner tone="error">We couldn&apos;t charge your card. Update it by 30 January.</Banner>
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}
