"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

/** Spec 004: the admin prompt playground (PRM-5, PRM-6). */

/** LinkedIn rejects connection notes longer than this; the prompt asks for it on every draft. */
const LINKEDIN_CHAR_LIMIT = 300;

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
  recentPosts: RecentPost[];
  recentPostsFetchedAt: string | null;
};

type TestResult = {
  draft: {
    message: string;
    personalizationReason: string;
    personalizationEvidence: string[];
    confidence: number;
    provider: string;
    model: string;
    demo: boolean;
  };
  recentPostsUsed: number;
  latencyMs: number;
};

type RunState = { status: "idle" } | { status: "running" } | { status: "done"; result: TestResult } | { status: "error"; error: string };

type MessageType = "" | "connection_request" | "follow_up" | "professional";

type Props = {
  promptKey: string;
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

export function PromptPlayground({ promptKey, initialVersions, initialActiveVersionId, provider }: Props) {
  const [versions, setVersions] = useState(initialVersions);
  const [activeVersionId, setActiveVersionId] = useState(initialActiveVersionId);
  const latest = versions[0] ?? null;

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
  const [messageType, setMessageType] = useState<MessageType>("");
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
    if (!window.confirm(`Make v${version.version} the prompt every new draft uses?`)) {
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
    if (activate && !window.confirm("Save this prompt as a new version and make it the one every new draft uses?")) {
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

  async function runTest(promptContent: string, setRun: (state: RunState) => void) {
    if (!prospect) {
      return;
    }
    setRun({ status: "running" });
    try {
      const result = await requestJson<TestResult>("/api/admin/prompts/test", {
        method: "POST",
        body: JSON.stringify({
          prospectId: prospect.id,
          content: promptContent,
          ...(messageType ? { messageType } : {}),
        }),
      });
      setRun({ status: "done", result });
    } catch (error) {
      setRun({ status: "error", error: error instanceof Error ? error.message : "Generation failed." });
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
        <p className={muted}>
          Prompt <code>{promptKey}</code>. Edit the prompt, test it on a real prospect (nothing is saved), then save it as a new
          version. Drafts use the <strong>active</strong> version{activeVersion ? ` (v${activeVersion.version})` : " (none: the prompt in code)"}.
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
                      setEditorRun({ status: "idle" });
                      setActiveRun({ status: "idle" });
                    }}
                  >
                    <span className="font-medium">{option.fullName}</span>
                    {option.companyName ? <span className={muted}> · {option.companyName}</span> : null}
                    <span className={`${muted} block`}>
                      {option.campaignName} · {option.ownerEmail} · {option.recentPosts.length} cached post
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
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={compare}
                disabled={!activeVersion}
                onChange={(event) => setCompare(event.target.checked)}
              />
              Compare with active{activeVersion ? ` (v${activeVersion.version})` : ""}
            </label>
            <button
              type="button"
              className={primaryButton}
              disabled={!prospect || running || !content.trim()}
              onClick={generate}
            >
              {running ? "Generating…" : "Generate draft"}
            </button>
          </div>
          <p className={`${muted} mt-2`}>
            {provider.label} · {provider.model}. Test drafts are not saved and LinkedIn is not called: only cached posts are used.
          </p>

          <div className={`mt-3 grid gap-3 ${compare && activeRun.status !== "idle" ? "md:grid-cols-2" : ""}`}>
            <DraftResult title={dirty ? "Editor (unsaved)" : `Editor (v${base?.version ?? "–"})`} run={editorRun} />
            {compare && activeRun.status !== "idle" ? (
              <DraftResult title={`Active (v${activeVersion?.version ?? "–"})`} run={activeRun} />
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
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
        Campaign: {prospect.campaignName} · Owner: {prospect.ownerEmail}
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

function DraftResult({ title, run }: { title: string; run: RunState }) {
  const length = useMemo(() => (run.status === "done" ? Array.from(run.result.draft.message).length : 0), [run]);
  if (run.status === "idle") {
    return null;
  }
  return (
    <div className="rounded-md border border-gray-200 p-3 dark:border-gray-700">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {run.status === "running" ? <p className={muted}>Generating…</p> : null}
      {run.status === "error" ? <pre className="whitespace-pre-wrap text-xs text-red-600">{run.error}</pre> : null}
      {run.status === "done" ? (
        <div className="space-y-2 text-sm">
          <p className="whitespace-pre-wrap rounded-md bg-gray-50 p-2 dark:bg-gray-800">{run.result.draft.message}</p>
          <p className={`text-xs font-medium ${length > LINKEDIN_CHAR_LIMIT ? "text-red-600" : "text-green-700 dark:text-green-400"}`}>
            {length} / {LINKEDIN_CHAR_LIMIT} characters
          </p>
          <div>
            <p className="text-xs font-medium">Why this personalisation</p>
            <p className="text-xs">{run.result.draft.personalizationReason}</p>
          </div>
          <div>
            <p className="text-xs font-medium">Evidence</p>
            <ul className="list-disc pl-4 text-xs">
              {run.result.draft.personalizationEvidence.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          </div>
          <p className={muted}>
            Confidence {run.result.draft.confidence.toFixed(2)} · {run.result.draft.provider} · {run.result.draft.model} ·{" "}
            {(run.result.latencyMs / 1000).toFixed(1)} s · {run.result.recentPostsUsed} post
            {run.result.recentPostsUsed === 1 ? "" : "s"} used{run.result.draft.demo ? " · DEMO OUTPUT" : ""}
          </p>
        </div>
      ) : null}
    </div>
  );
}
