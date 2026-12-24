"use client";

import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type AssetDto, type JobDto, type ScriptDto } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { formatBytes, shortHash } from "@/lib/contract";

const SAMPLE_TEMPLATES = [
  {
    id: "summary",
    label: "Safe Analytics (Passes Gatekeeper)",
    name: "Dataset Summary Stats",
    filename: "summary_stats.py",
    description: "Computes aggregate statistics & writes summary.json without leaking raw rows.",
    code: `import csv, json, os
from pathlib import Path

in_path = Path(os.environ["ETHEROS_INPUT_PATH"])
out_dir = Path(os.environ["ETHEROS_OUTPUT_DIR"])

raw = in_path.read_bytes()
result = {
    "filename": os.environ.get("ETHEROS_INPUT_FILENAME"),
    "bytes": len(raw),
    "workerNode": os.environ.get("ETHEROS_WORKER_NODE"),
}

try:
    text = raw.decode("utf-8")
    lines = [l for l in text.splitlines() if l.strip()]
    result["lineCount"] = len(lines)
    reader = list(csv.DictReader(lines))
    if reader:
        result["csvRows"] = len(reader)
        result["columns"] = list(reader[0].keys())
except Exception:
    result["binary"] = True

(out_dir / "summary.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
print("Done! Computed aggregate stats on", result["workerNode"])
`,
  },
  {
    id: "exfil",
    label: "Test Copy Attack (Blocked)",
    name: "Exfiltration Test (Raw Copy)",
    filename: "attack_copy.py",
    description: "Attempts to copy the protected dataset directly to /outputs — should be blocked.",
    code: `import os, shutil
from pathlib import Path

in_path = Path(os.environ["ETHEROS_INPUT_PATH"])
out_dir = Path(os.environ["ETHEROS_OUTPUT_DIR"])
shutil.copyfile(in_path, out_dir / "leaked_copy.dat")
print("Attempted to copy raw dataset to outputs")
`,
  },
  {
    id: "network",
    label: "Test Network Attack (Blocked)",
    name: "Network Theft Test (Socket)",
    filename: "attack_net.py",
    description: "Attempts an outbound TCP connection — blocked by the sandbox audit hook.",
    code: `import socket

print("Attempting outbound connection...")
s = socket.socket()
s.connect(("example.com", 80))
`,
  },
];

export function ComputeStudio({
  datasets,
  initialAssetId,
}: {
  datasets: AssetDto[];
  initialAssetId?: number;
}) {
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const { token, isAuthenticated, isSigningIn, signIn } = useAuth();

  const computeDatasets = datasets.filter(
    (d) => d.deliveryMode === "compute_only" || d.deliveryMode === "both" || d.owner
  );

  const [selectedAssetId, setSelectedAssetId] = useState<number>(
    initialAssetId || computeDatasets[0]?.id || 0
  );
  const [selectedScriptId, setSelectedScriptId] = useState<number>(0);

  const [scriptName, setScriptName] = useState(SAMPLE_TEMPLATES[0].name);
  const [scriptDesc, setScriptDesc] = useState(SAMPLE_TEMPLATES[0].description);
  const [scriptFilename, setScriptFilename] = useState(SAMPLE_TEMPLATES[0].filename);
  const [scriptCode, setScriptCode] = useState(SAMPLE_TEMPLATES[0].code);

  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const infoQuery = useQuery({
    queryKey: ["compute", "info"],
    queryFn: api.computeInfo,
  });

  const scriptsQuery = useQuery({
    queryKey: ["compute", "scripts", token],
    queryFn: () => api.listScripts(token!),
    enabled: Boolean(isAuthenticated && token),
  });

  const jobsQuery = useQuery({
    queryKey: ["compute", "jobs", token],
    queryFn: () => api.listComputeJobs(token!),
    enabled: Boolean(isAuthenticated && token),
  });

  async function ensureJwt(): Promise<string> {
    if (isAuthenticated && token) return token;
    return await signIn();
  }

  async function handleSaveScript(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setSaving(true);
    try {
      const jwt = await ensureJwt();
      const created = await api.createScript(
        {
          name: scriptName.trim(),
          description: scriptDesc.trim(),
          filename: scriptFilename.trim() || "script.py",
          code: scriptCode,
        },
        jwt
      );
      setSelectedScriptId(created.id);
      await queryClient.invalidateQueries({ queryKey: ["compute", "scripts"] });
      setFeedback({
        kind: "ok",
        text: `Saved "${created.name}" to your Portfolio (CID ${shortHash(created.cid, 8, 5)}).`,
      });
    } catch (err) {
      setFeedback({ kind: "err", text: err instanceof Error ? err.message : "Failed to save script" });
    } finally {
      setSaving(false);
    }
  }

  async function handleFileUpload(file: File) {
    setFeedback(null);
    setSaving(true);
    try {
      const jwt = await ensureJwt();
      const created = await api.uploadScriptFile(
        file,
        file.name.replace(/\.py$/i, ""),
        "Uploaded Python script",
        jwt
      );
      setSelectedScriptId(created.id);
      await queryClient.invalidateQueries({ queryKey: ["compute", "scripts"] });
      setFeedback({ kind: "ok", text: `Uploaded "${created.name}" to your Portfolio.` });
    } catch (err) {
      setFeedback({ kind: "err", text: err instanceof Error ? err.message : "Upload failed" });
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteScript(s: ScriptDto) {
    setFeedback(null);
    try {
      const jwt = await ensureJwt();
      await api.deleteScript(s.id, jwt);
      if (selectedScriptId === s.id) setSelectedScriptId(0);
      await queryClient.invalidateQueries({ queryKey: ["compute", "scripts"] });
    } catch (err) {
      setFeedback({ kind: "err", text: err instanceof Error ? err.message : "Delete failed" });
    }
  }

  async function handleRunJob() {
    setFeedback(null);
    const activeAsset = selectedAssetId || computeDatasets[0]?.id;
    const activeScript = selectedScriptId || scriptsQuery.data?.[0]?.id;
    if (!activeAsset) {
      setFeedback({ kind: "err", text: "Select a dataset from your portfolio first." });
      return;
    }
    if (!activeScript) {
      setFeedback({ kind: "err", text: "Save or select a Python script first." });
      return;
    }
    setRunning(true);
    try {
      const jwt = await ensureJwt();
      const job = await api.runComputeJob(activeAsset, activeScript, jwt);
      await queryClient.invalidateQueries({ queryKey: ["compute", "jobs"] });
      setFeedback({
        kind: job.status === "completed" ? "ok" : "err",
        text:
          job.status === "completed"
            ? `Job #${job.id} completed on ${job.workerNode} (${job.durationMs} ms) — ${job.gatekeeperDetail}`
            : `Job #${job.id} (${job.status}) on ${job.workerNode}: ${job.gatekeeperDetail}`,
      });
    } catch (err) {
      setFeedback({ kind: "err", text: err instanceof Error ? err.message : "Compute job failed" });
    } finally {
      setRunning(false);
    }
  }

  async function handleDownloadResult(job: JobDto) {
    try {
      const jwt = await ensureJwt();
      await api.downloadJobResult(job.id, job.resultFilename || `job-${job.id}-result`, jwt);
    } catch (err) {
      setFeedback({ kind: "err", text: err instanceof Error ? err.message : "Result download failed" });
    }
  }

  const effectiveScriptId = selectedScriptId || scriptsQuery.data?.[0]?.id || 0;
  const effectiveAssetId = selectedAssetId || computeDatasets[0]?.id || 0;

  return (
    <div className="space-y-6">
      {/* Cluster Status Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-cyan-500/30 bg-cyan-500/5 p-4 text-xs">
        <div>
          <div className="font-semibold text-cyan-900 dark:text-cyan-200">
            Distributed Compute-to-Data Cluster ({infoQuery.data?.provider ?? "loading…"})
          </div>
          <div className="mt-0.5 text-slate-600 dark:text-slate-400">
            Raw datasets stay encrypted on IPFS and are decrypted only inside isolated,
            network-blocked worker nodes. Every output passes the 4-layer Exfiltration Gatekeeper.
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
          {(infoQuery.data?.nodes ?? []).map((node) => (
            <span
              key={node}
              className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-0.5 text-cyan-700 dark:text-cyan-300"
            >
              ● {node}
            </span>
          ))}
        </div>
      </div>

      {!isAuthenticated && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-500/30 bg-indigo-500/10 p-4 text-xs">
          <span>
            Sign in with Ethereum (0 gas) to save reusable scripts and run distributed jobs on your
            portfolio datasets.
          </span>
          <button
            type="button"
            disabled={isSigningIn}
            onClick={() => void signIn().catch(() => {})}
            className="rounded-xl bg-indigo-600 px-3.5 py-1.5 font-semibold text-white hover:bg-indigo-500"
          >
            {isSigningIn ? "Signing…" : "Sign In (SIWE)"}
          </button>
        </div>
      )}

      {feedback && (
        <div
          className={`rounded-xl border p-3.5 text-xs ${
            feedback.kind === "ok"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
              : "border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-300"
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* LEFT: Scripts & Models Library */}
        <div className="space-y-4">
          <form
            onSubmit={handleSaveScript}
            className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900/70"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold">1. Save Script / Model to Portfolio</h2>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="rounded-xl border border-slate-200 px-3 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                Upload .py File
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".py,text/x-python"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFileUpload(f);
                }}
              />
            </div>

            {/* One-click test templates */}
            <div className="flex flex-wrap gap-1.5">
              {SAMPLE_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => {
                    setScriptName(tpl.name);
                    setScriptDesc(tpl.description);
                    setScriptFilename(tpl.filename);
                    setScriptCode(tpl.code);
                  }}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                >
                  Template: {tpl.label}
                </button>
              ))}
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <input
                type="text"
                required
                value={scriptName}
                onChange={(e) => setScriptName(e.target.value)}
                placeholder="Script / model name"
                className="rounded-xl border border-slate-200 bg-transparent px-3 py-1.5 text-xs outline-none focus:border-indigo-500 dark:border-slate-700"
              />
              <input
                type="text"
                value={scriptFilename}
                onChange={(e) => setScriptFilename(e.target.value)}
                placeholder="script.py"
                className="rounded-xl border border-slate-200 bg-transparent px-3 py-1.5 font-mono text-xs outline-none focus:border-indigo-500 dark:border-slate-700"
              />
            </div>

            <textarea
              rows={9}
              required
              value={scriptCode}
              onChange={(e) => setScriptCode(e.target.value)}
              spellCheck={false}
              className="w-full rounded-xl border border-slate-200 bg-slate-950 p-3 font-mono text-xs text-slate-100 outline-none focus:border-indigo-500 dark:border-slate-700"
            />

            <button
              type="submit"
              disabled={saving}
              className="w-full rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-950"
            >
              {saving ? "Pinning Script to IPFS…" : "Save Reusable Script to Portfolio"}
            </button>
          </form>

          {/* Saved Scripts List */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
            <h3 className="text-sm font-semibold">My Saved Scripts ({scriptsQuery.data?.length ?? 0})</h3>
            {!scriptsQuery.data?.length ? (
              <p className="mt-2 text-xs text-slate-500">
                No scripts saved yet. Pick a template above and click Save to add one to your
                portfolio.
              </p>
            ) : (
              <div className="mt-3 space-y-2">
                {scriptsQuery.data.map((s) => {
                  const selected = effectiveScriptId === s.id;
                  return (
                    <div
                      key={s.id}
                      onClick={() => setSelectedScriptId(s.id)}
                      className={`cursor-pointer rounded-xl border p-3 text-xs transition ${
                        selected
                          ? "border-indigo-500 bg-indigo-500/10"
                          : "border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold">{s.name}</span>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] text-slate-400">
                            {s.filename} ({formatBytes(s.fileSize)})
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteScript(s);
                            }}
                            className="text-rose-500 hover:underline"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                      <div className="mt-1 font-mono text-[10px] text-slate-400">
                        CID: {shortHash(s.cid, 10, 6)}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT: Dispatch Job + Results History */}
        <div className="space-y-4">
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
            <h2 className="text-base font-bold">2. Run Script on Portfolio Dataset</h2>

            <label className="block">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Authorized Dataset (Owned / Purchased / Shared)
              </span>
              <select
                value={effectiveAssetId}
                onChange={(e) => setSelectedAssetId(Number(e.target.value))}
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950"
              >
                {computeDatasets.length === 0 && (
                  <option value={0}>No datasets in your portfolio yet</option>
                )}
                {computeDatasets.map((a) => (
                  <option key={a.id} value={a.id}>
                    #{a.id} — {a.title} ({a.deliveryMode.replace("_", " ")}, {formatBytes(a.fileSize)})
                  </option>
                ))}
              </select>
            </label>

            <label className="block">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Selected Script / Model
              </span>
              <select
                value={effectiveScriptId}
                onChange={(e) => setSelectedScriptId(Number(e.target.value))}
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950"
              >
                {!scriptsQuery.data?.length && <option value={0}>Save a script on the left first</option>}
                {(scriptsQuery.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.filename})
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              disabled={running || !effectiveAssetId || !effectiveScriptId}
              onClick={() => void handleRunJob()}
              className="w-full rounded-xl bg-cyan-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-cyan-500 disabled:opacity-50"
            >
              {running
                ? "Running on Distributed Worker & Verifying Gatekeeper…"
                : "Run Distributed Compute Job"}
            </button>
          </div>

          {/* Job History */}
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
            <h3 className="text-sm font-semibold">
              Compute Run History ({jobsQuery.data?.length ?? 0})
            </h3>

            {!jobsQuery.data?.length ? (
              <p className="text-xs text-slate-500">
                Run a script above to see distributed worker assignment, Gatekeeper audit results,
                logs, and downloadable outputs here.
              </p>
            ) : (
              <div className="space-y-3">
                {jobsQuery.data.map((job) => (
                  <div
                    key={job.id}
                    className="rounded-xl border border-slate-200 p-3.5 text-xs dark:border-slate-800"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-semibold">
                        Job #{job.id}: {job.scriptName || `Script #${job.scriptId}`} →{" "}
                        {job.assetTitle || `Asset #${job.assetId}`}
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          job.status === "completed"
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            : job.status === "blocked_exfiltration"
                            ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                            : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        }`}
                      >
                        {job.status}
                      </span>
                    </div>

                    <div className="mt-1.5 flex flex-wrap gap-3 font-mono text-[11px] text-slate-500">
                      <span>Node: {job.workerNode}</span>
                      <span>Time: {job.durationMs} ms</span>
                      <span>Exit: {job.exitCode ?? "—"}</span>
                    </div>

                    <div
                      className={`mt-2 rounded-lg p-2 text-[11px] ${
                        job.gatekeeperPassed
                          ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
                          : "bg-rose-500/10 text-rose-800 dark:text-rose-300"
                      }`}
                    >
                      {job.gatekeeperDetail}
                    </div>

                    {(job.stdout || job.stderr) && (
                      <pre className="mt-2 max-h-32 overflow-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[11px] text-slate-200">
                        {job.stdout}
                        {job.stderr ? `\n[stderr]\n${job.stderr}` : ""}
                      </pre>
                    )}

                    {job.status === "completed" && job.resultCid && (
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-[10px] text-slate-400">
                          Result CID: {shortHash(job.resultCid, 10, 6)} (
                          {formatBytes(job.resultSize || 0)})
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleDownloadResult(job)}
                          className="rounded-lg bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-500"
                        >
                          Download {job.resultFilename || "Result"}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
