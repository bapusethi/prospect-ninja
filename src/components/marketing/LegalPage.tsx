import { notFound } from "next/navigation";
import { pageStatus } from "@/config/marketing";
import { LEGAL_DOCS, type LegalDocId } from "./legalContent";
import { MarketingShell } from "./MarketingShell";
import styles from "./marketing.module.css";

/** WEB-5: a legal document, or 404 while it isn't approved. */
export function LegalPage({ id }: { id: LegalDocId }) {
  const status = pageStatus(id);
  if (status === "hidden") {
    notFound();
  }
  const doc = LEGAL_DOCS[id];
  return (
    <MarketingShell status={status}>
      <article className={`${styles.wrap} ${styles.page} ${styles.legal}`}>
        <h1 className={styles.pageTitle}>{doc.title}</h1>
        <p className={styles.updated}>Last updated: {doc.updated}</p>
        <p>{doc.intro}</p>
        {doc.sections.map((section) => (
          <section key={section.heading}>
            <h2>{section.heading}</h2>
            {section.paragraphs?.map((text) => <p key={text}>{text}</p>)}
            {section.items ? (
              <ul>
                {section.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ) : null}
          </section>
        ))}
      </article>
    </MarketingShell>
  );
}
