"use client";

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import {
  DEFAULT_WEIGHTS,
  ITEM_IDS,
  lengthDescription,
  MAX_JUDGE_BATCH,
  MAX_WEIGHT,
  MIN_WEIGHT,
  normalizeWeight,
  PENALTY_ITEMS,
  RUBRIC,
  scoreJudgement,
  scoreRange,
  summarizeScores,
  WEIGHT_STEP,
  type Judgement,
  type Weights,
} from "@/modules/ai/judge";
import { linkedinAccountLimits } from "@/config/linkedinAccounts";
import { NOTE_LIMIT_PLACEHOLDER, noteLimitBlock } from "@/modules/ai/noteLimit";

/** Spec 004: the admin prompt playground (PRM-5, PRM-6), with spec 007's judge (JDG-7). */

type Version = {
  id: string;
  version: number;
  content: string;
  note: string;
  createdAt: string;
  createdBy: { email: string; name: string } | null;
  isActive: boolean;
};

type RecentPost = { date: string; text: string; isRepost: boolean; url?: string };

type ProspectOption = {
  id: string;
  fullName: string;
  headline: string | null;
  jobTitle: string | null;
  companyName: string | null;
  linkedinUrl: string;
  isDemo: boolean;
  campaignName: string;
  ownerEmail: string;
  /** The owner's LinkedIn type (spec 011, FLA-1). */
  ownerPremium: boolean;
  recentPosts: RecentPost[];
  recentPostsFetchedAt: string | null;
};

type DraftOutput = {
  message: string;
  personalizationReason: string;
  personalizationEvidence: string[];
  confidence: number;
  provider: string;
  model: string;
  demo: boolean;
};

type DraftItem = {
  draft: DraftOutput | null;
  error?: string;
  judgement: Judgement | null;
  judgeError?: string;
};

type TestResult = {
  /** The note limit the drafts were written and judged for (spec 011, FLA-3). */
  noteLimit: number;
  drafts: DraftItem[];
  recentPostsUsed: number;
  latencyMs: number;
};

type RunState =
  | { status: "idle" }
  | { status: "running" }
  | { status: "done"; result: TestResult; prospectId: string; linkedinPremium: boolean; judged: boolean; rejudging?: boolean; rejudgeError?: string }
  | { status: "error"; error: string };

type SetRun = Dispatch<SetStateAction<RunState>>;

type MessageType = "" | "connection_request" | "follow_up" | "professional";

type Props = {
  promptKey: string;
  /** Whose drafts this prompt writes (spec 011, FLA-3). */
  forPremium: boolean;
  initialVersions: Version[];
  initialActiveVersionId: string | null;
  provider: { id: string; label: string; model: string; demo: boolean };
};

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error ?? `Request failed (${response.status}).`);
  }
  return body as T;
}

function formatDate(value: string) {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

const buttonBase =
  "inline-flex items-center justify-center rounded-md px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50";
const primaryButton = `${buttonBase} bg-indigo-600 text-white hover:bg-indigo-500`;
const secondaryButton = `${buttonBase} border border-gray-300 bg-white text-gray-800 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 dark:hover:bg-gray-700`;
const panel = "rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-900";
const heading = "mb-3 text-base font-semibold text-gray-900 dark:text-gray-100";
const muted = "text-xs text-gray-500 dark:text-gray-400";
const input =
  "w-full rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100";

export function PromptPlayground({ promptKey, forPremium, initialVersions, initialActiveVersionId, provider }: Props) {
  const [versions, setVersions] = useState(initialVersions);
  const [activeVersionId, setActiveVersionId] = useState(initialActiveVersionId);
  const latest = versions[0] ?? null;
  const users = forPremium ? "Premium users" : "Non-premium users";

  // Editor: starts from the latest version (not necessarily the active one).
  const [base, setBase] = useState<Version | null>(latest);
  const [content, setContent] = useState(latest?.content ?? "");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const dirty = content !== (base?.content ?? "");
  const activeVersion = versions.find((version) => version.id === activeVersionId) ?? null;

  // Test panel.
  const [query, setQuery] = useState("");
  const [prospects, setProspects] = useState<ProspectOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [prospect, setProspect] = useState<ProspectOption | null>(null);
  const [messageType, setMessageType] = useState<MessageType>("connection_request");
  const [draftCount, setDraftCount] = useState(3);
  // Starts as the owner's type each time a prospect is picked (spec 011, FLA-3).
  const [linkedinPremium, setLinkedinPremium] = useState(true);
  const noteLimit = linkedinAccountLimits(linkedinPremium).noteMaxChars;
  const limitBlock = noteLimitBlock(content, noteLimit);
  const [weights, setWeights] = useState<Weights>(DEFAULT_WEIGHTS);
  const [compare, setCompare] = useState(false);
  const [editorRun, setEditorRun] = useState<RunState>({ status: "idle" });
  const [activeRun, setActiveRun] = useState<RunState>({ status: "idle" });

  const refreshVersions = useCallback(async () => {
    const list = await requestJson<{ versions: Version[]; activeVersionId: string | null }>(
      `/api/admin/prompts?key=${encodeURIComponent(promptKey)}`,
    );
    setVersions(list.versions);
    setActiveVersionId(list.activeVersionId);
    return list;
  }, [promptKey]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setSearching(true);
      setSearchError(null);
      try {
        const result = await requestJson<{ prospects: ProspectOption[] }>(
          `/api/admin/prompts/prospects?q=${encodeURIComponent(query)}`,
          { signal: controller.signal },
        );
        setProspects(result.prospects);
      } catch (error) {
        if (!controller.signal.aborted) {
          setSearchError(error instanceof Error ? error.message : "Search failed.");
        }
      } finally {
        if (!controller.signal.aborted) {
          setSearching(false);
        }
      }
    }, 250);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [query]);

  function loadVersion(version: Version) {
    if (dirty && !window.confirm(`Discard your unsaved changes and load v${version.version}?`)) {
      return;
    }
    setBase(version);
    setContent(version.content);
    setNotice(null);
  }

  async function activate(version: Version) {
    if (!window.confirm(`Make v${version.version} the prompt every new draft for ${users} uses?`)) {
      return;
    }
    setNotice(null);
    try {
      await requestJson(`/api/admin/prompts/${version.id}/activate`, { method: "POST" });
      await refreshVersions();
      setNotice({ kind: "ok", text: `v${version.version} is now active.` });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "Activation failed." });
    }
  }

  async function save(activate: boolean) {
    if (activate && !window.confirm(`Save this prompt as a new version and make it the one every new draft for ${users} uses?`)) {
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const { version } = await requestJson<{ version: { id: string; version: number } }>("/api/admin/prompts", {
        method: "POST",
        body: JSON.stringify({ key: promptKey, content, note, activate }),
      });
      const list = await refreshVersions();
      setBase(list.versions.find((row) => row.id === version.id) ?? null);
      setNote("");
      setNotice({
        kind: "ok",
        text: activate ? `Saved v${version.version} and made it active.` : `Saved v${version.version}. It is not active yet.`,
      });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "Save failed." });
    } finally {
      setSaving(false);
    }
  }

  const judging = messageType === "connection_request";

  async function runTest(promptContent: string, setRun: SetRun) {
    if (!prospect) {
      return;
    }
    const prospectId = prospect.id;
    setRun({ status: "running" });
    try {
      const result = await requestJson<TestResult>("/api/admin/prompts/test", {
        method: "POST",
        body: JSON.stringify({
          prospectId,
          content: promptContent,
          count: draftCount,
          judge: judging,
          linkedinPremium,
          ...(messageType ? { messageType } : {}),
        }),
      });
      setRun({ status: "done", result, prospectId, linkedinPremium, judged: judging });
    } catch (error) {
      setRun({ status: "error", error: error instanceof Error ? error.message : "Generation failed." });
    }
  }

  /** Judge again: re-judges the drafts already shown, in one call (spec 007, JDG-7). */
  async function judgeAgain(run: RunState, setRun: SetRun) {
    if (run.status !== "done") {
      return;
    }
    const written = run.result.drafts.flatMap((item, index) => (item.draft ? [{ index, message: item.draft.message }] : []));
    if (written.length === 0) {
      return;
    }
    setRun((current) => (current.status === "done" ? { ...current, rejudging: true, rejudgeError: undefined } : current));
    try {
      const { judgements } = await requestJson<{ judgements: Array<{ judgement: Judgement | null; judgeError?: string }> }>(
        "/api/admin/prompts/judge",
        {
          method: "POST",
          body: JSON.stringify({
            prospectId: run.prospectId,
            linkedinPremium: run.linkedinPremium,
            messages: written.map((item) => item.message),
          }),
        },
      );
      setRun((current) => {
        if (current.status !== "done") {
          return current;
        }
        const drafts = current.result.drafts.map((item) => ({ ...item }));
        written.forEach((item, position) => {
          const next = judgements[position];
          drafts[item.index] = {
            ...drafts[item.index],
            judgement: next?.judgement ?? null,
            judgeError: next?.judgeError,
          };
        });
        return { ...current, result: { ...current.result, drafts }, rejudging: false };
      });
    } catch (error) {
      setRun((current) =>
        current.status === "done"
          ? { ...current, rejudging: false, rejudgeError: error instanceof Error ? error.message : "Judging failed." }
          : current,
      );
    }
  }

  function generate() {
    void runTest(content, setEditorRun);
    if (compare && activeVersion) {
      void runTest(activeVersion.content, setActiveRun);
    } else {
      setActiveRun({ status: "idle" });
    }
  }

  const running = editorRun.status === "running" || activeRun.status === "running";
  const editorLabel = dirty ? `Editor (unsaved, from v${base?.version ?? "–"})` : `Editor (v${base?.version ?? "–"})`;

  return (
    <div className="space-y-4 p-4 text-gray-900 dark:text-gray-100">
      <div>
        <h1 className="text-xl font-semibold">Prompt playground</h1>
        <nav aria-label="Prompt" className="my-2 flex gap-2">
          {[true, false].map((premium) => (
            // A full page load, so the editor starts from the other prompt.
            <a
              key={String(premium)}
              href={premium ? "/admin/prompts" : "/admin/prompts?for=non-premium"}
              aria-current={premium === forPremium ? "page" : undefined}
              className={premium === forPremium ? primaryButton : secondaryButton}
              onClick={(event) => {
                if (dirty && !window.confirm("Discard your unsaved changes?")) {
                  event.preventDefault();
                }
              }}
            >
              {premium ? "Premium users" : "Non-premium users"}
            </a>
          ))}
        </nav>
        <p className={muted}>
          Prompt <code>{promptKey}</code>. Edit the prompt, test it on a real prospect (nothing is saved), then save it as a new
          version. Drafts for {users} use the <strong>active</strong> version{activeVersion ? ` (v${activeVersion.version})` : " (none: the prompt in code)"}.
        </p>
      </div>

      {provider.demo ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
          AI_PROVIDER is <code>demo</code>: drafts come from local templates and <strong>ignore the prompt</strong>. Configure a real
          AI provider to test prompt changes.
        </div>
      ) : null}

      {notice ? (
        <div
          className={`rounded-md p-3 text-sm ${
            notice.kind === "ok"
              ? "border border-green-300 bg-green-50 text-green-900 dark:border-green-700 dark:bg-green-950 dark:text-green-100"
              : "border border-red-300 bg-red-50 text-red-900 dark:border-red-700 dark:bg-red-950 dark:text-red-100"
          }`}
          role="status"
        >
          {notice.text}
        </div>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[260px_minmax(0,1fr)_minmax(0,1fr)]">
        {/* Versions */}
        <section className={panel}>
          <h2 className={heading}>Versions</h2>
          {versions.length === 0 ? <p className={muted}>No saved versions. Drafts use the prompt in code.</p> : null}
          <ul className="space-y-2">
            {versions.map((version) => (
              <li
                key={version.id}
                className={`rounded-md border p-2 text-sm ${
                  base?.id === version.id ? "border-indigo-400 dark:border-indigo-500" : "border-gray-200 dark:border-gray-700"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">v{version.version}</span>
                  {version.id === activeVersionId ? (
                    <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800 dark:bg-green-900 dark:text-green-100">
                      Active
                    </span>
                  ) : null}
                </div>
                {version.note ? <p className="mt-1">{version.note}</p> : null}
                <p className={`${muted} mt-1`}>
                  {formatDate(version.createdAt)}
                  {version.createdBy ? ` · ${version.createdBy.email}` : ""}
                </p>
                <div className="mt-2 flex gap-2">
                  <button type="button" className={secondaryButton} onClick={() => loadVersion(version)}>
                    Load
                  </button>
                  {version.id !== activeVersionId ? (
                    <button type="button" className={secondaryButton} onClick={() => activate(version)}>
                      Activate
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>

        {/* Editor */}
        <section className={`${panel} flex flex-col`}>
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold">{editorLabel}</h2>
            <button
              type="button"
              className={secondaryButton}
              disabled={!dirty}
              onClick={() => setContent(base?.content ?? "")}
            >
              Reset
            </button>
          </div>
          <textarea
            aria-label="System prompt"
            className={`${input} min-h-[480px] flex-1 font-mono text-xs leading-relaxed`}
            value={content}
            onChange={(event) => setContent(event.target.value)}
            spellCheck={false}
          />
          <p className={`${muted} mt-1`}>{content.length.toLocaleString()} characters</p>
          <p className={`${muted} mt-1`}>
            You can write {NOTE_LIMIT_PLACEHOLDER} for the length limit: it becomes {linkedinAccountLimits(true).noteMaxChars}{" "}
            for Premium users and {linkedinAccountLimits(false).noteMaxChars} for Non-premium.
          </p>
          <label className="mt-3 block text-sm font-medium" htmlFor="prompt-note">
            Note for this version
          </label>
          <input
            id="prompt-note"
            className={`${input} mt-1`}
            placeholder="What changed and why"
            maxLength={200}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={secondaryButton} disabled={saving || !dirty || !content.trim()} onClick={() => save(false)}>
              Save as new version
            </button>
            <button type="button" className={primaryButton} disabled={saving || !dirty || !content.trim()} onClick={() => save(true)}>
              Save &amp; make active
            </button>
          </div>
          <p className={`${muted} mt-2`}>Saving always creates a new version. Earlier versions are never changed.</p>
        </section>

        {/* Test */}
        <section className={panel}>
          <h2 className={heading}>Test on a prospect</h2>
          <input
            className={input}
            placeholder="Search by name, company, headline or LinkedIn URL"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="mt-2 max-h-56 overflow-y-auto rounded-md border border-gray-200 dark:border-gray-700">
            {searching && prospects.length === 0 ? <p className={`${muted} p-2`}>Searching…</p> : null}
            {searchError ? <p className="p-2 text-xs text-red-600">{searchError}</p> : null}
            {!searching && !searchError && prospects.length === 0 ? <p className={`${muted} p-2`}>No prospects found.</p> : null}
            <ul>
              {prospects.map((option) => (
                <li key={option.id}>
                  <button
                    type="button"
                    className={`w-full px-2 py-1.5 text-left text-sm hover:bg-gray-50 dark:hover:bg-gray-800 ${
                      prospect?.id === option.id ? "bg-indigo-50 dark:bg-indigo-950" : ""
                    }`}
                    onClick={() => {
                      setProspect(option);
                      setLinkedinPremium(option.ownerPremium);
                      setEditorRun({ status: "idle" });
                      setActiveRun({ status: "idle" });
                    }}
                  >
                    <span className="font-medium">{option.fullName}</span>
                    {option.companyName ? <span className={muted}> · {option.companyName}</span> : null}
                    <span className={`${muted} block`}>
                      {option.campaignName} · {option.ownerEmail} ({linkedinTypeLabel(option.ownerPremium)}) · {option.recentPosts.length} cached post
                      {option.recentPosts.length === 1 ? "" : "s"}
                      {option.isDemo ? " · demo" : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          {prospect ? <ProspectDetails prospect={prospect} /> : null}

          <div className="mt-3 flex flex-wrap items-end gap-3">
            <label className="text-sm">
              <span className="block font-medium">Message type</span>
              <select
                className={`${input} mt-1 w-auto`}
                value={messageType}
                onChange={(event) => setMessageType(event.target.value as MessageType)}
              >
                <option value="">Default (as real drafting)</option>
                <option value="connection_request">Connection request</option>
                <option value="professional">Professional</option>
                <option value="follow_up">Follow-up</option>
              </select>
            </label>
            <label className="text-sm">
              <span className="block font-medium">Test as LinkedIn type</span>
              <select
                className={`${input} mt-1 w-auto`}
                value={linkedinPremium ? "premium" : "free"}
                disabled={!prospect}
                onChange={(event) => setLinkedinPremium(event.target.value === "premium")}
              >
                {[true, false].map((premium) => (
                  <option key={String(premium)} value={premium ? "premium" : "free"}>
                    {linkedinTypeLabel(premium)}
                    {prospect?.ownerPremium === premium ? " (owner)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={compare}
                disabled={!activeVersion}
                onChange={(event) => setCompare(event.target.checked)}
              />
              Compare with active{activeVersion ? ` (v${activeVersion.version})` : ""}
            </label>
            <label className="text-sm">
              <span className="block font-medium">Drafts</span>
              <input
                type="number"
                className={`${input} mt-1 w-20`}
                min={1}
                max={MAX_JUDGE_BATCH}
                step={1}
                value={draftCount}
                onChange={(event) => {
                  const next = Math.round(Number(event.target.value));
                  setDraftCount(Number.isFinite(next) ? Math.min(MAX_JUDGE_BATCH, Math.max(1, next)) : 1);
                }}
              />
            </label>
            <button
              type="button"
              className={primaryButton}
              disabled={!prospect || running || !content.trim()}
              onClick={generate}
            >
              {running ? "Generating…" : draftCount === 1 ? "Generate draft" : `Generate ${draftCount} drafts`}
            </button>
          </div>
          <p className={`${muted} mt-2`}>
            {provider.label} · {provider.model}. Test drafts are not saved and LinkedIn is not called: only cached posts are used.
            {judging
              ? " Connection requests are scored by the LLM judge."
              : " Only connection requests are scored."}
          </p>

          {prospect && linkedinPremium !== forPremium ? (
            <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
              This test is for a {linkedinPremium ? "Premium" : "Non-premium"} user, but you are editing the prompt for {users}.
              Their real drafts use the other prompt.
            </p>
          ) : null}

          {limitBlock ? (
            <div className="mt-3 rounded-md border border-gray-200 bg-gray-50 p-2 text-xs dark:border-gray-700 dark:bg-gray-800">
              <p className="font-medium">
                Added at the end of this prompt for a non-premium user (not saved with it), because the prompt
                doesn&apos;t say {noteLimit} or still says {linkedinAccountLimits(true).noteMaxChars}
              </p>
              <p className="mt-1">{limitBlock}</p>
            </div>
          ) : null}

          {judging ? <WeightsPanel weights={weights} onChange={setWeights} noteLimit={noteLimit} /> : null}

          <div className={`mt-3 grid gap-3 ${compare && activeRun.status !== "idle" ? "md:grid-cols-2" : ""}`}>
            <DraftResult
              title={dirty ? "Editor (unsaved)" : `Editor (v${base?.version ?? "–"})`}
              run={editorRun}
              weights={weights}
              onJudgeAgain={() => judgeAgain(editorRun, setEditorRun)}
            />
            {compare && activeRun.status !== "idle" ? (
              <DraftResult
                title={`Active (v${activeVersion?.version ?? "–"})`}
                run={activeRun}
                weights={weights}
                onJudgeAgain={() => judgeAgain(activeRun, setActiveRun)}
              />
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
}

/** "Non-premium · 200 characters". */
function linkedinTypeLabel(premium: boolean) {
  return `${premium ? "Premium" : "Non-premium"} · ${linkedinAccountLimits(premium).noteMaxChars} characters`;
}

function ProspectDetails({ prospect }: { prospect: ProspectOption }) {
  return (
    <div className="mt-3 rounded-md bg-gray-50 p-3 text-sm dark:bg-gray-800">
      <p className="font-semibold">{prospect.fullName}</p>
      {prospect.headline || prospect.jobTitle ? <p>{prospect.headline ?? prospect.jobTitle}</p> : null}
      <a className="break-all text-xs text-indigo-600 hover:underline dark:text-indigo-400" href={prospect.linkedinUrl} target="_blank" rel="noreferrer">
        {prospect.linkedinUrl}
      </a>
      <p className={`${muted} mt-1`}>
        Campaign: {prospect.campaignName} · Owner: {prospect.ownerEmail} ({linkedinTypeLabel(prospect.ownerPremium)})
      </p>
      <div className="mt-2">
        <p className="text-xs font-medium">
          Recent activity (cached
          {prospect.recentPostsFetchedAt ? ` ${formatDate(prospect.recentPostsFetchedAt)}` : ""})
        </p>
        {prospect.isDemo ? (
          <p className={muted}>Demo prospect: drafting uses no activity.</p>
        ) : prospect.recentPosts.length === 0 ? (
          <p className={muted}>No cached activity. The draft is written without posts.</p>
        ) : (
          <ul className="mt-1 space-y-1">
            {prospect.recentPosts.map((post, index) => (
              <li key={`${post.date}-${index}`} className="text-xs">
                <span className="font-medium">
                  {post.date}
                  {post.isRepost ? " (shared)" : ""}:
                </span>{" "}
                <span className="line-clamp-2">{post.text}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function formatScore(value: number) {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(2)}`;
}

function WeightsPanel({
  weights,
  onChange,
  noteLimit,
}: {
  weights: Weights;
  onChange: (weights: Weights) => void;
  noteLimit: number;
}) {
  const range = scoreRange(weights);
  const changed = ITEM_IDS.some((id) => weights[id] !== DEFAULT_WEIGHTS[id]);
  return (
    <details className="mt-3 rounded-md border border-gray-200 p-3 dark:border-gray-700">
      <summary className="cursor-pointer text-sm font-medium">
        Weights · scores range from {formatScore(range.min)} to {formatScore(range.max)}
        {changed ? " · changed" : ""}
      </summary>
      <p className={`${muted} mt-2`}>
        Score = Σ weight × value. Items that add points are worth 0 to +1 each; penalties −1 to 0 each. Changing a weight
        re-scores every draft at once, without judging again. Weights are not saved.
      </p>
      <table className="mt-2 w-full text-xs">
        <tbody>
          {ITEM_IDS.map((id) => (
            <tr key={id} className="border-t border-gray-100 dark:border-gray-800">
              <td className="py-1 pr-2 font-mono">{id}</td>
              <td className="py-1 pr-2">
                <span className="font-medium">{RUBRIC[id].label}</span>
                <span className={`${muted} block`}>{id === "C5" ? lengthDescription(noteLimit) : RUBRIC[id].description}</span>
              </td>
              <td className="py-1 text-right">
                <input
                  type="number"
                  aria-label={`Weight for ${id}`}
                  className={`${input} w-20 text-right`}
                  min={MIN_WEIGHT}
                  max={MAX_WEIGHT}
                  step={WEIGHT_STEP}
                  value={weights[id]}
                  onChange={(event) => onChange({ ...weights, [id]: normalizeWeight(Number(event.target.value)) })}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className={`${secondaryButton} mt-2`} disabled={!changed} onClick={() => onChange(DEFAULT_WEIGHTS)}>
        Reset to defaults
      </button>
    </details>
  );
}

function scoreTone(total: number, range: { min: number; max: number }, gated: boolean) {
  if (gated) {
    return "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-100";
  }
  const share = range.max > 0 ? total / range.max : 0;
  if (share >= 0.7) return "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-100";
  if (share >= 0.4) return "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-100";
  return "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-100";
}

function DraftResult({
  title,
  run,
  weights,
  onJudgeAgain,
}: {
  title: string;
  run: RunState;
  weights: Weights;
  onJudgeAgain: () => void;
}) {
  if (run.status === "idle") {
    return null;
  }
  const scores =
    run.status === "done" && run.judged
      ? run.result.drafts.map((item) => (item.judgement ? scoreJudgement(item.judgement, weights) : null))
      : [];
  const summary = summarizeScores(scores.flatMap((score) => (score ? [score.total] : [])));
  const range = scoreRange(weights);
  return (
    <div className="rounded-md border border-gray-200 p-3 dark:border-gray-700">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {run.status === "running" ? <p className={muted}>Generating…</p> : null}
      {run.status === "error" ? <pre className="whitespace-pre-wrap text-xs text-red-600">{run.error}</pre> : null}
      {run.status === "done" ? (
        <div className="space-y-3 text-sm">
          {run.judged ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-gray-50 p-2 text-xs dark:bg-gray-800">
              {summary ? (
                <>
                  <span className="font-semibold">Mean {formatScore(summary.mean)}</span>
                  <span>Min {formatScore(summary.min)}</span>
                  <span>Max {formatScore(summary.max)}</span>
                  <span className={muted}>
                    {summary.count} of {run.result.drafts.length} scored · range {formatScore(range.min)} to {formatScore(range.max)}
                  </span>
                </>
              ) : (
                <span className={muted}>No draft was scored.</span>
              )}
              <button
                type="button"
                className={`${secondaryButton} ml-auto`}
                disabled={run.rejudging || !run.result.drafts.some((item) => item.draft)}
                onClick={onJudgeAgain}
              >
                {run.rejudging ? "Judging…" : "Judge again"}
              </button>
            </div>
          ) : null}
          {run.status === "done" && run.rejudgeError ? <p className="text-xs text-red-600">{run.rejudgeError}</p> : null}
          {run.result.drafts.map((item, index) => (
            <DraftCard
              key={index}
              index={index}
              item={item}
              judged={run.judged}
              noteLimit={run.result.noteLimit}
              score={scores[index] ?? null}
            />
          ))}
          <p className={muted}>
            Limit {run.result.noteLimit} characters · {(run.result.latencyMs / 1000).toFixed(1)} s to write · {run.result.recentPostsUsed} post
            {run.result.recentPostsUsed === 1 ? "" : "s"} used
          </p>
        </div>
      ) : null}
    </div>
  );
}

function DraftCard({
  index,
  item,
  judged,
  score,
  noteLimit,
}: {
  index: number;
  item: DraftItem;
  judged: boolean;
  score: ReturnType<typeof scoreJudgement> | null;
  noteLimit: number;
}) {
  if (!item.draft) {
    return (
      <div className="rounded-md border border-red-200 p-2 dark:border-red-800">
        <p className="text-xs font-semibold">Draft {index + 1}</p>
        <pre className="whitespace-pre-wrap text-xs text-red-600">{item.error ?? "Generation failed."}</pre>
      </div>
    );
  }
  const draft = item.draft;
  const length = Array.from(draft.message.trim()).length;
  const judgement = item.judgement;
  return (
    <div className="rounded-md border border-gray-200 p-2 dark:border-gray-700">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold">Draft {index + 1}</span>
        {judged && score ? (
          <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${scoreTone(score.total, score.range, score.gated)}`}>
            {score.gated ? `Gated · ${formatScore(score.total)}` : formatScore(score.total)}
          </span>
        ) : null}
        {judged && !judgement ? (
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-700 dark:bg-gray-800 dark:text-gray-200">
            Not scored
          </span>
        ) : null}
      </div>
      <p className="whitespace-pre-wrap rounded-md bg-gray-50 p-2 dark:bg-gray-800">{draft.message}</p>
      <p className={`mt-1 text-xs font-medium ${length > noteLimit ? "text-red-600" : "text-green-700 dark:text-green-400"}`}>
        {length} / {noteLimit} characters
      </p>
      {judged && item.judgeError ? <p className="mt-1 text-xs text-red-600">Not scored: {item.judgeError.replace(/^Not scored: /, "")}</p> : null}
      {judgement?.gate ? (
        <p className="mt-1 text-xs text-red-600">
          Gated ({judgement.gate.id}): {judgement.gate.reason}
        </p>
      ) : null}
      {judgement?.items && score ? <ScoreBreakdown judgement={judgement} score={score} /> : null}
      <details className="mt-1">
        <summary className="cursor-pointer text-xs font-medium">Drafter&apos;s notes</summary>
        <div className="mt-1 space-y-1">
          <p className="text-xs">{draft.personalizationReason}</p>
          <ul className="list-disc pl-4 text-xs">
            {draft.personalizationEvidence.map((evidence, evidenceIndex) => (
              <li key={evidenceIndex}>{evidence}</li>
            ))}
          </ul>
          <p className={muted}>
            Confidence {draft.confidence.toFixed(2)} · {draft.provider} · {draft.model}
            {draft.demo ? " · DEMO OUTPUT" : ""}
          </p>
        </div>
      </details>
    </div>
  );
}

function ScoreBreakdown({ judgement, score }: { judgement: Judgement; score: ReturnType<typeof scoreJudgement> }) {
  const items = judgement.items;
  if (!items) {
    return null;
  }
  return (
    <details className="mt-1">
      <summary className="cursor-pointer text-xs font-medium">Score breakdown</summary>
      <table className="mt-1 w-full text-xs">
        <thead>
          <tr className={muted}>
            <th className="text-left font-normal">Item</th>
            <th className="text-right font-normal">Value</th>
            <th className="whitespace-nowrap px-1 text-right font-normal">Weight</th>
            <th className="text-right font-normal">Points</th>
          </tr>
        </thead>
        <tbody>
          {score.lines.map((line) => {
            const result = items[line.id];
            const penalty = (PENALTY_ITEMS as readonly string[]).includes(line.id);
            return (
              <tr key={line.id} className="border-t border-gray-100 align-top dark:border-gray-800">
                <td className="py-1 pr-2">
                  <span className="font-medium">
                    {line.id} {line.label}
                  </span>
                  <span className={`${muted} block`}>
                    {result.reason}
                    {result.quote ? ` “${result.quote}”` : ""}
                  </span>
                </td>
                <td className="py-1 text-right">{result.judged ? line.value.toFixed(2) : "–"}</td>
                <td className="px-1 py-1 text-right">{line.weight.toFixed(1)}</td>
                <td
                  className={`py-1 text-right font-medium ${
                    penalty && line.points < 0 ? "text-red-600" : line.points > 0 ? "text-green-700 dark:text-green-400" : ""
                  }`}
                >
                  {formatScore(line.points)}
                </td>
              </tr>
            );
          })}
          <tr className="border-t border-gray-300 dark:border-gray-600">
            <td className="py-1 font-semibold">Total</td>
            <td />
            <td />
            <td className="py-1 text-right font-semibold">{formatScore(score.total)}</td>
          </tr>
        </tbody>
      </table>
      <p className={`${muted} mt-1`}>
        Judged by {judgement.provider} · {judgement.model}
        {judgement.demo ? " (code checks only)" : ""} · {(judgement.latencyMs / 1000).toFixed(1)} s
      </p>
    </details>
  );
}
