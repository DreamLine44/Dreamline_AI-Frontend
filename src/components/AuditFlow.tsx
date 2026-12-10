import { useEffect, useRef, useState } from "react";
import { Download, FileArchive, ShieldCheck } from "lucide-react";
import { apiBlob, ApiError } from "../lib/api";
import { formatBytes } from "../lib/format";
import { useToast } from "../context/ToastContext";
import { Notice, Spinner } from "./ui";

const MAX = 20 * 1024 * 1024;
interface Done { url: string; stats: { label: string; value: string }[] }

/** Upload a ZIP or source file, run the project audit, download the result. Used on the Audit page and inside chat. */
export default function AuditFlow() {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);

  useEffect(() => () => { if (done) URL.revokeObjectURL(done.url); }, [done]);

  function pick(f: File | undefined) {
    if (!f) return;
    if (f.size > MAX) { toast.error("The file must be 20 MiB or smaller."); return; }
    setDone(null); setFile(f);
  }

  async function run() {
    if (!file || !consent) return;
    setBusy(true); setDone(null);
    try {
      const form = new FormData();
      form.append("confirmProviderProcessing", "true");
      form.append("project", file, file.name);
      const { blob, headers } = await apiBlob("/projects/audit", { method: "POST", form });
      const stat = (label: string, name: string) => ({ label, value: headers.get(name) ?? "n/a" });
      setDone({
        url: URL.createObjectURL(blob),
        stats: [stat("Files reviewed", "X-Project-Files-Reviewed"), stat("Files changed", "X-Project-Files-Changed"), stat("Findings", "X-Project-Findings"), stat("Files skipped", "X-Project-Files-Skipped")]
      });
      toast.success("Audit finished.");
    } catch (e) { toast.error(e instanceof ApiError ? e.message : "The audit failed."); }
    finally { setBusy(false); }
  }

  return (
    <div className="stack">
      <div className="drop" onClick={() => input.current?.click()} onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); pick(e.dataTransfer.files[0]); }} role="button" tabIndex={0}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") input.current?.click(); }}>
        <FileArchive size={30} aria-hidden />
        {file ? <strong>{file.name} <span className="muted small">({formatBytes(file.size)})</span></strong> : <strong>Drop a ZIP or source file, or click to choose</strong>}
        <span className="small muted">Up to 20 MiB. Code is read, never run.</span>
        <input ref={input} type="file" hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
      </div>

      <label className="check">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <span>I agree that eligible source files will be sent to the configured AI provider for review. Secret-like files are skipped.</span>
      </label>

      <Notice tone="warn">This is an AI-assisted review, not a guarantee. Read the patches and run your own tests before using them. Limited to 5 audits per hour; large projects can take several minutes.</Notice>

      <div className="row end">
        <button className="btn primary" disabled={!file || !consent || busy} onClick={run}>
          {busy ? <Spinner label="Auditing, please keep this tab open" /> : <><ShieldCheck size={18} /> Start audit</>}
        </button>
      </div>

      {done && (
        <section className="result-card stack">
          <h2>Audit ready</h2>
          <dl className="stats">{done.stats.map((s) => <div key={s.label}><dt>{s.label}</dt><dd>{s.value}</dd></div>)}</dl>
          <a className="btn primary" href={done.url} download="dreamline-project-audit.zip"><Download size={18} /> Download results (ZIP)</a>
        </section>
      )}
    </div>
  );
}
