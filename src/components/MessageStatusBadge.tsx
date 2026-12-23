import { Badge } from "@/components/Badge";
import { SEND_STATE_LABEL, type SendFields, sendState } from "@/modules/limits/invitationText";

/** A message's status. One the app is sending, or will send later, says so instead of "Approved" (spec 010). */
export function MessageStatusBadge({ message }: { message: SendFields & { status: string } }) {
  const state = sendState(message);
  return state === "sending" || state === "waiting" ? (
    <Badge status={state}>{SEND_STATE_LABEL[state]}</Badge>
  ) : (
    <Badge status={message.status} />
  );
}
