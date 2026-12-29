import type { BestOfRecord } from "@/modules/ai/bestOf";
import type { GateId } from "@/modules/ai/judge";
import { DEFAULT_NOTE_LIMIT } from "@/modules/ai/noteLimit";
import styles from "./JudgePanel.module.css";

const GATE_LABEL = { G2: "empty", G4: "leftover placeholder" } as const;

/**
 * Spec 008, BO3-6: what the judge decided for one outreach message, on
 * /admin/outreachMessage/{id}. Read-only; rendered on the server.
 */
export function JudgePanel({ record, storedBody }: { record: BestOfRecord | null; storedBody: string }) {
  const winner = record?.candidates[record.winnerIndex];
  const gateLabel = (gate: GateId) =>
    gate === "G1" ? `over ${record?.noteLimit ?? DEFAULT_NOTE_LIMIT} characters` : GATE_LABEL[gate];
  const summary = !record
    ? "not judged"
    : winner?.score === null || winner?.score === undefined
      ? "not scored"
      : `${winner.score} · best of ${record.candidates.length}`;

  return (
    <details className={styles.panel}>
      <summary className={styles.header}>
        <span>Judge</span>
        <span>{summary}</span>
      </summary>
      <div className={styles.body}>
        {!record ? (
          <p className={styles.meta}>
            This draft was written without the judge (one draft, before spec 008, or DRAFT_CANDIDATES=1).
          </p>
        ) : (
          <>
            <p className={styles.meta}>
              {record.picked === "score" ? "Highest score won." : "Fallback: no draft could be scored, so the first valid one was kept."}{" "}
              Judge: {record.provider} / {record.model} · {record.latencyMs} ms
              {record.error ? ` · error: ${record.error}` : ""}
            </p>
            {winner && winner.body !== storedBody ? (
              <p className={styles.note}>The message has been edited since the judge picked it.</p>
            ) : null}
            {record.candidates.map((candidate, index) => (
              <div
                key={index}
                className={`${styles.candidate} ${index === record.winnerIndex ? styles.winner : ""}`}
              >
                <div className={styles.row}>
                  <span>
                    Draft {index + 1}
                    {index === record.winnerIndex ? " · kept" : ""}
                  </span>
                  <span>
                    {candidate.gate
                      ? `Gated ${candidate.gate} (${gateLabel(candidate.gate)}) · ${candidate.score ?? "—"}`
                      : candidate.score === null
                        ? "not scored"
                        : candidate.score}
                  </span>
                </div>
                {candidate.body ? <div className={styles.text}>{candidate.body}</div> : null}
                {candidate.error ? <div className={styles.note}>{candidate.error}</div> : null}
              </div>
            ))}
          </>
        )}
      </div>
    </details>
  );
}
