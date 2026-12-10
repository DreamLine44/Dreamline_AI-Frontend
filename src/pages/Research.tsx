import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { FileSearch, Link2, Telescope } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { timeAgo } from "../lib/format";
import type { Extraction, ResearchStatus, ResearchTask } from "../lib/types";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import Markdown from "../components/Markdown";
import SourcesDropdown from "../components/SourcesDropdown";
import { ConfirmDialog, EmptyState, Notice, PageHead, Spinner } from "../components/ui";

interface Stored { id: string; input: string; model: "mini" | "pro"; createdAt: string }
const FINAL = new Set(["completed", "failed"]);

export default function Research() {
  const toast = useToast();
  const { user } = useAuth();
  const storeKey = `dreamline.research.${user?.id}`;
  const [status, setStatus] = useState<ResearchStatus | null>(null);
  const [tasks, setTasks] = useState<Record<string, ResearchTask>>({});
  const [stored, setStored] = useState<Stored[]>(() => {
    try { return JSON.parse(localStorage.getItem(storeKey) ?? "[]") as Stored[]; } catch { return []; }
  });
  const [selected, setSelected] = useState<string | null>(null);

  const [input, setInput] = useState("");
  const [model, setModel] = useState<"mini" | "pro">("mini");
  const [starting, setStarting] = useState(false);
  const [confirmPro, setConfirmPro] = useState(false);
  const idem = useRef<{ sig: string; key: string } | null>(null);

  useEffect(() => { api<ResearchStatus>("/research/status").then(setStatus).catch(() => setStatus(null)); }, []);
  useEffect(() => {
    api<{ tasks: ResearchTask[] }>("/research/tasks?limit=20")
      .then(({ tasks: recent }) => {
        const nextStored = recent.map(({ id, input, model, createdAt }) => ({ id, input, model, createdAt }));
        setStored(nextStored);
        setTasks((currentTasks) => ({
          ...currentTasks,
          ...Object.fromEntries(recent.map((task) => [task.id, { ...currentTasks[task.id], ...task }]))
        }));
        setSelected((current) => current && nextStored.some((task) => task.id === current)
          ? current
          : nextStored[0]?.id ?? null);
      })
      .catch((error) => toast.error(error instanceof ApiError ? error.message : "Could not load research tasks."));
  }, [toast]);
  useEffect(() => { try { localStorage.setItem(storeKey, JSON.stringify(stored)); } catch { /* storage blocked */ } }, [stored, storeKey]);

  const refresh = useCallback(async (id: string) => {
    try {
      const task = await api<ResearchTask>(`/research/tasks/${id}`);
      setTasks((t) => ({ ...t, [id]: task }));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setStored((s) => s.filter((x) => x.id !== id));
    }
  }, []);

  useEffect(() => {
    if (selected && tasks[selected]?.status === "completed" && tasks[selected].report === undefined) {
      void refresh(selected);
    }
  }, [selected, tasks, refresh]);

  // Load known tasks once, then poll the unfinished ones every 6 seconds (the API allows 60 checks/minute).
  useEffect(() => { stored.slice(0, 10).forEach((s) => { if (!tasks[s.id]) void refresh(s.id); }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  useEffect(() => {
    const open = stored.filter((s) => !FINAL.has(tasks[s.id]?.status ?? "pending")).slice(0, 5);
    if (!open.length) return;
    const timer = window.setInterval(() => open.forEach((s) => void refresh(s.id)), 6000);
    return () => window.clearInterval(timer);
  }, [stored, tasks, refresh]);

  async function start(e: FormEvent) {
    e.preventDefault();
    if (model === "pro") {
      setConfirmPro(true);
      return;
    }
    await submit(false);
  }

  async function submit(confirmHighCost: boolean) {
    const text = input.trim();
    if (!text) return;
    const sig = `${model}:${text}`;
    if (idem.current?.sig !== sig) idem.current = { sig, key: crypto.randomUUID() };
    setStarting(true);
    try {
      const task = await api<ResearchTask>("/research/tasks", {
        method: "POST",
        body: { input: text, model, ...(confirmHighCost ? { confirmHighCost: true } : {}) },
        headers: { "Idempotency-Key": idem.current.key }
      });
      idem.current = null;
      setTasks((t) => ({ ...t, [task.id]: task }));
      setStored((s) => [{ id: task.id, input: text, model, createdAt: task.createdAt }, ...s.filter((x) => x.id !== task.id)].slice(0, 20));
      setSelected(task.id); setInput("");
      toast.success("Research started. This can take a few minutes.");
    } catch (err) { toast.error(err instanceof ApiError ? err.message : "Could not start the research."); }
    finally { setStarting(false); }
  }

  const current = selected ? tasks[selected] : null;

  return (
    <div className="page">
      <PageHead title="Research" subtitle="Dig into a topic with deep research, or read a single web page." />
      {status && (
        <div className="row wrap">
          <Pill ok={status.deepResearchEnabled} label="Deep research" />
          <Pill ok={status.websiteExtractionEnabled} label="Page reader" />
          <Pill ok={status.enabled} label="Web search in chat" />
        </div>
      )}

      <div className="grid-2">
        <section className="panel stack">
          <h2><Telescope size={18} /> Deep research</h2>
          <p className="muted small">Runs in the background and returns a cited report. “Mini” is quicker and cheaper; “Pro” goes deeper. Limited to 3 new tasks per hour.</p>
          {status && !status.deepResearchEnabled && <Notice tone="warn">Deep research is not configured on the server.</Notice>}
          <form className="stack" onSubmit={start}>
            <label className="field">What should be researched?
              <textarea className="textarea" rows={4} value={input} maxLength={4000} onChange={(e) => setInput(e.target.value)}
                placeholder="e.g. How do small restaurants in West Africa handle delivery without their own fleet?" />
              <small className="muted">{input.length}/4000</small>
            </label>
            <div className="row wrap">
              <label className="field inline">Depth
                <select className="select" value={model} onChange={(e) => setModel(e.target.value as "mini" | "pro")}>
                  <option value="mini">Mini (default)</option><option value="pro">Pro</option>
                </select>
              </label>
              <span className="grow" />
              <button className="btn primary" disabled={!input.trim() || starting || status?.deepResearchEnabled === false}>{starting ? <Spinner /> : "Start research"}</button>
            </div>
          </form>

          <h3>Your tasks</h3>
          {stored.length === 0 && <p className="small muted">Tasks you start appear here. They are tracked in this browser.</p>}
          <ul className="task-list">
            {stored.map((s) => {
              const t = tasks[s.id];
              return (
                <li key={s.id}>
                  <button className={`task ${selected === s.id ? "active" : ""}`} onClick={() => setSelected(s.id)}>
                    <span className="task-input">{s.input}</span>
                    <span className="row small muted"><StatusPill status={t?.status ?? "pending"} /> {s.model} · {timeAgo(s.createdAt)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="panel stack">
          {!current ? <EmptyState icon={<FileSearch size={28} />} title="Select a research task">Its report and sources show up here.</EmptyState> : (
            <>
              <div className="row wrap"><StatusPill status={current.status} /><span className="small muted">{current.model} · {timeAgo(current.createdAt)}{current.usageCredits != null ? ` · ${current.usageCredits} credits` : ""}</span></div>
              <h3 className="clamp">{current.input}</h3>
              {!FINAL.has(current.status) && <Spinner label="Researching… this page updates automatically." />}
              {current.status === "failed" && <Notice tone="error">The research failed ({current.errorCode ?? "provider error"}). Start it again.</Notice>}
              {current.report && <Markdown>{current.report}</Markdown>}
              {current.sources && <SourcesDropdown sources={current.sources} />}
            </>
          )}
        </section>
      </div>

      <Extractor enabled={status?.websiteExtractionEnabled !== false} />
      {confirmPro && (
        <ConfirmDialog
          title="Start Pro research?"
          confirmLabel="I understand — start"
          onConfirm={() => { setConfirmPro(false); void submit(true); }}
          onCancel={() => setConfirmPro(false)}
        >
          <p>Pro research can use substantially more provider credits than Mini. Check the current Tavily pricing and confirm only if you accept the possible cost.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function Extractor({ enabled }: { enabled: boolean }) {
  const toast = useToast();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Extraction | null>(null);

  async function run(e: FormEvent) {
    e.preventDefault();
    if (!/^https:\/\//i.test(url.trim())) { toast.error("Enter a full address starting with https://"); return; }
    setBusy(true); setResult(null);
    try { setResult(await api<Extraction>("/research/extract", { method: "POST", body: { url: url.trim() } })); }
    catch (err) { toast.error(err instanceof ApiError ? err.message : "Could not read that page."); }
    finally { setBusy(false); }
  }

  return (
    <section className="panel stack">
      <h2><Link2 size={18} /> Read a web page</h2>
      <p className="muted small">Fetches one public HTTPS page as text. Nothing is saved. Limited to 5 pages per hour.</p>
      {!enabled && <Notice tone="warn">Page reading is not configured on the server.</Notice>}
      <form className="row wrap" onSubmit={run}>
        <input className="input grow" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/article" aria-label="Page address" />
        <button className="btn primary" disabled={!url.trim() || busy || !enabled}>{busy ? <Spinner /> : "Read page"}</button>
      </form>
      {result && (
        <div className="stack">
          <div>
            <h3>{result.source.title || result.source.url}</h3>
            <SourcesDropdown sources={[{
              title: result.source.title || result.source.url,
              url: result.source.url,
              publishedAt: result.source.publishedAt
            }]} label="Page source" />
          </div>
          <Notice tone="warn">{result.trustNotice}{result.truncated ? " The text was shortened to fit." : ""}</Notice>
          <div className="reader"><Markdown>{result.content}</Markdown></div>
        </div>
      )}
    </section>
  );
}

const Pill = ({ ok, label }: { ok: boolean; label: string }) => <span className={`pill ${ok ? "ok" : "off"}`}>{label}: {ok ? "on" : "not configured"}</span>;
const StatusPill = ({ status }: { status: string }) => <span className={`pill s-${status}`}>{status.replace("_", " ")}</span>;
