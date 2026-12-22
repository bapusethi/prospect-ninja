"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useState, type ReactNode } from "react";
import { Button } from "@/components/Button";
import { PROSPECT_DELETED_EVENT } from "@/components/ProspectDeleteButton";

type Selection = {
  /** Rows on this page that can be deleted (not yet contacted). */
  selectableIds: string[];
  selected: string[];
  toggle: (id: string) => void;
  toggleAll: () => void;
  clear: () => void;
};

const SelectionContext = createContext<Selection | null>(null);

function useSelection(): Selection {
  const selection = useContext(SelectionContext);
  if (!selection) {
    throw new Error("Prospect selection controls must be inside ProspectSelectionProvider.");
  }
  return selection;
}

/** Holds which prospect rows on the current page are ticked for bulk delete. */
export function ProspectSelectionProvider({
  selectableIds,
  children,
}: {
  selectableIds: string[];
  children: ReactNode;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  // Drop IDs that left the page (deleted, or a new page of results).
  const selected = picked.filter((id) => selectableIds.includes(id));
  const allSelected = selectableIds.length > 0 && selected.length === selectableIds.length;

  const value: Selection = {
    selectableIds,
    selected,
    toggle: (id) =>
      setPicked((current) =>
        current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
      ),
    toggleAll: () => setPicked(allSelected ? [] : selectableIds),
    clear: () => setPicked([]),
  };
  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}

export function ProspectSelectAll() {
  const { selectableIds, selected, toggleAll } = useSelection();
  const all = selectableIds.length > 0 && selected.length === selectableIds.length;
  return (
    <input
      type="checkbox"
      checked={all}
      ref={(input) => {
        if (input) {
          input.indeterminate = selected.length > 0 && !all;
        }
      }}
      disabled={selectableIds.length === 0}
      onChange={toggleAll}
      aria-label="Select all prospects on this page"
    />
  );
}

export function ProspectSelectRow({ id, name }: { id: string; name: string }) {
  const { selected, toggle } = useSelection();
  return (
    <input
      type="checkbox"
      checked={selected.includes(id)}
      onChange={() => toggle(id)}
      aria-label={`Select ${name}`}
    />
  );
}

/** "N selected" with a Delete button; hidden until something is ticked. */
export function ProspectBulkDeleteBar({ className }: { className?: string }) {
  const router = useRouter();
  const { selected, clear } = useSelection();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  async function onDelete() {
    const count = selected.length;
    if (
      !window.confirm(
        `Delete ${count} prospect${count === 1 ? "" : "s"} and their drafts? They won't be discovered again. Any discovered today give their slot back so you can discover someone else.`,
      )
    ) {
      return;
    }
    setPending(true);
    setMessage(null);
    const response = await fetch("/api/v1/prospects/bulk-delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: selected }),
    });
    const data = (await response.json()) as {
      error?: string;
      deleted?: number;
      skipped?: { id: string; reason: string }[];
    };
    setPending(false);
    if (!response.ok) {
      setMessage({ error: true, text: data.error ?? "Delete failed." });
      return;
    }
    const skipped = data.skipped?.length ?? 0;
    setMessage(
      skipped > 0
        ? {
            error: true,
            text: `Deleted ${data.deleted ?? 0}. ${skipped} could not be deleted: ${data.skipped?.[0]?.reason}`,
          }
        : null,
    );
    clear();
    window.dispatchEvent(new Event(PROSPECT_DELETED_EVENT));
    router.refresh();
  }

  if (selected.length === 0 && !message) {
    return null;
  }
  return (
    <div className={className}>
      {selected.length > 0 ? (
        <>
          <span>{selected.length} selected</span>
          <Button type="button" variant="ghost" onClick={clear} disabled={pending}>
            Clear
          </Button>
          <Button type="button" variant="danger" onClick={onDelete} disabled={pending}>
            {pending ? "Deleting…" : `Delete ${selected.length}`}
          </Button>
        </>
      ) : null}
      {message ? (
        <span style={{ color: message.error ? "var(--danger)" : undefined }}>{message.text}</span>
      ) : null}
    </div>
  );
}
