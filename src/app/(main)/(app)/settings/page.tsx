import Link from "next/link";
import { Banner } from "@/components/Banner";
import { Card } from "@/components/Card";
import { PageHeader } from "@/components/PageHeader";
import { ConnectLinkedInPanel } from "@/components/ConnectLinkedInPanel";
import { SettingsPanel } from "@/components/SettingsPanel";
import { env } from "@/lib/env";
import { requireUser } from "@/lib/session";
import {
  getLinkedInConnection,
  listConnections,
} from "@/modules/integrations/service";
import { getLinkedinLimits } from "@/modules/limits/linkedinAccount";

export default async function SettingsPage() {
  // Open on hold, so the user can still disconnect LinkedIn (spec 006, PAY-6).
  const user = await requireUser({ allowOnHold: true });
  const [connections, linkedin, limits] = await Promise.all([
    listConnections(user.id),
    getLinkedInConnection(user.id),
    getLinkedinLimits(user.id),
  ]);

  return (
    <>
      <PageHeader
        kicker="Workspace"
        title="Settings"
        description="API keys stay on the server. This app never collects LinkedIn passwords."
      />
      <Banner>
        OpenAI is{" "}
        {env.openaiApiKey
          ? `configured (${env.openaiModel}).`
          : "not configured — DEMO OUTPUT templates are used. An external AI model is not called."}{" "}
        Prospect discovery uses{" "}
        {linkedin.live
          ? "LinkedIn search through your linked account, with AI match scoring."
          : "DEMO DATA — connect your LinkedIn account below to search real people."}{" "}
        HeyReach is {env.heyreachApiKey ? "configured" : "not configured"}.
      </Banner>
      <Card>
        <h2 style={{ marginBottom: 8 }}>Billing</h2>
        <p style={{ color: "var(--muted)" }}>
          Your plan, card and invoices are on the <Link href="/billing">Billing</Link> page.
        </p>
      </Card>
      <Card>
        <h2 style={{ marginBottom: 8 }}>Your LinkedIn account</h2>
        <p style={{ color: "var(--muted)", marginBottom: 12 }}>
          Linked through Unipile. Prospect discovery searches LinkedIn from this
          account, and approved messages are sent from it: a direct message to
          connections, otherwise a connection request with your message as the
          note.
        </p>
        {limits.premium ? null : (
          <p style={{ color: "var(--muted)", marginBottom: 12 }}>
            LinkedIn type: <strong>Non-premium</strong>. Notes can be up to {limits.noteMaxChars} characters, and LinkedIn
            allows about {limits.requestsWithNotePerMonth} connection requests a month with one. If you have LinkedIn
            Premium now, contact us.
          </p>
        )}
        <ConnectLinkedInPanel
          initial={{
            configured: linkedin.configured,
            status: linkedin.status,
            displayName: linkedin.displayName,
            lastError: linkedin.lastError,
            live: linkedin.live,
          }}
          showSkip={false}
        />
      </Card>
      <Card>
        <h2 style={{ marginBottom: 8 }}>Fallback provider</h2>
        <p style={{ color: "var(--muted)", marginBottom: 12 }}>
          Used only when no LinkedIn account is linked. The demo adapter records
          sends without delivering them.
        </p>
        <SettingsPanel connections={connections} />
      </Card>
    </>
  );
}
