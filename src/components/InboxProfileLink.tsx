import styles from "@/app/(main)/(app)/(active)/inbox/inbox.module.css";
import { IconLinkedIn } from "@/components/icons";

export function InboxProfileLink({ name, profileUrl }: { name: string; profileUrl: string | null }) {
  return profileUrl ? (
    <a
      className={styles.channel}
      href={profileUrl}
      target="_blank"
      rel="noopener noreferrer"
      title="Open LinkedIn profile"
      aria-label={`Open ${name}'s LinkedIn profile`}
    >
      <IconLinkedIn size={24} />
    </a>
  ) : (
    <span className={styles.channel} title="LinkedIn">
      <IconLinkedIn size={24} />
    </span>
  );
}
