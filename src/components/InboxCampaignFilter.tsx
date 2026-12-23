"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/Button";
import { NO_CAMPAIGN, NO_CAMPAIGN_LABEL } from "@/modules/inbox/constants";
import styles from "./InboxCampaignFilter.module.css";

/**
 * Multi-select campaign filter for the inbox, keeping the open tab. Nothing
 * ticked means All: every thread, with or without a campaign.
 */
export function InboxCampaignFilter({
  campaigns,
  selected,
}: {
  campaigns: { id: string; name: string }[];
  selected: string[];
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>(selected);

  useEffect(() => {
    if (!open) {
      return;
    }
    function onPointerDown(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const options = [{ id: NO_CAMPAIGN, name: NO_CAMPAIGN_LABEL }, ...campaigns];
  const names = options.filter((option) => selected.includes(option.id)).map((option) => option.name);
  const summary =
    names.length === 0 ? "All" : names.length === 1 ? names[0] : `${names.length} selected`;

  function toggle(id: string) {
    setDraft((ids) => (ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]));
  }

  function apply() {
    const query = new URLSearchParams(searchParams);
    query.delete("campaignId");
    // Everything ticked is the same as All.
    if (draft.length < options.length) {
      for (const id of draft) {
        query.append("campaignId", id);
      }
    }
    const search = query.toString();
    setOpen(false);
    trigger.current?.focus();
    router.push(search ? `/inbox?${search}` : "/inbox");
  }

  return (
    <div className={styles.root} ref={root}>
      <button
        ref={trigger}
        type="button"
        className={styles.trigger}
        aria-expanded={open}
        title={names.length > 1 ? names.join(", ") : undefined}
        onClick={() => {
          setDraft(selected);
          setOpen(!open);
        }}
      >
        <span className={styles.label}>Campaigns:</span>
        <span className={styles.summary}>{summary}</span>
        <span className={styles.caret} aria-hidden>
          ▾
        </span>
      </button>
      {open ? (
        <div className={styles.menu} role="group" aria-label="Filter by campaign">
          <div className={styles.options}>
            <label className={styles.option}>
              <input type="checkbox" checked={draft.length === 0} onChange={() => setDraft([])} />
              <span>All</span>
            </label>
            {options.map((option) => (
              <label key={option.id} className={styles.option}>
                <input
                  type="checkbox"
                  checked={draft.includes(option.id)}
                  onChange={() => toggle(option.id)}
                />
                <span>{option.name}</span>
              </label>
            ))}
          </div>
          <div className={styles.footer}>
            <Button type="button" onClick={apply}>
              Apply
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
