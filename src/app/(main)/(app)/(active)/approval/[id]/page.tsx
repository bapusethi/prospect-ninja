import { notFound } from "next/navigation";
import { Card } from "@/components/Card";
import { MessageReview } from "@/components/MessageReview";
import { MessageStatusBadge } from "@/components/MessageStatusBadge";
import { PageHeader } from "@/components/PageHeader";
import { formatDate } from "@/lib/dates";
import { requireUser } from "@/lib/session";
import { getLinkedInConnection } from "@/modules/integrations/service";
import { getInvitationUsage } from "@/modules/limits/invitations";
import { getLinkedinLimits } from "@/modules/limits/linkedinAccount";
import { sendState } from "@/modules/limits/invitationText";
import { getMessage } from "@/modules/outreach/service";

export default async function MessagePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const [message, linkedin, invitationUsage, linkedinLimits] = await Promise.all([
    getMessage(user.id, id),
    getLinkedInConnection(user.id),
    getInvitationUsage(user.id),
    getLinkedinLimits(user.id),
  ]);
  if (!message) {
    notFound();
  }

  return (
    <>
      <PageHeader
        kicker={message.campaign.name}
        title={message.prospect.fullName}
        description={[
          message.prospect.headline,
          message.prospect.companyName,
          message.prospect.location,
        ]
          .filter(Boolean)
          .join(" · ")}
        actions={<MessageStatusBadge message={message} />}
      />
      <div style={{ display: "grid", gap: 16, gridTemplateColumns: "1.2fr 0.8fr" }}>
        <Card>
          <MessageReview
            id={message.id}
            body={message.body}
            status={message.status}
            linkedinLive={linkedin.live}
            noteLimit={linkedinLimits.noteMaxChars}
            send={{
              state: sendState(message),
              reason: message.sendWaitReason,
              after: message.sendAfter?.toISOString() ?? null,
              limits: { perDay: invitationUsage.day.limit, perWeek: invitationUsage.week.limit },
            }}
          />
        </Card>
        <Card>
          <h2 style={{ marginBottom: 12 }}>Audit trail</h2>
          {message.auditEvents.length === 0 ? (
            <p style={{ color: "var(--muted)" }}>No events yet.</p>
          ) : (
            message.auditEvents.map((event) => (
              <div key={event.id} style={{ marginBottom: 12 }}>
                <strong>{event.action.replaceAll("_", " ")}</strong>
                <div style={{ color: "var(--muted)", fontSize: 13 }}>
                  {event.actor.name} · {formatDate(event.createdAt)}
                </div>
              </div>
            ))
          )}
        </Card>
      </div>
    </>
  );
}
