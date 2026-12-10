import { useState, type FormEvent } from "react";
import { api, ApiError } from "../lib/api";
import type { Activity, ActivityStatus } from "../lib/types";
import { Modal, Notice, Spinner } from "./ui";

export const PLAN_COLUMNS: { status: ActivityStatus; label: string }[] = [
  { status: "planned", label: "Planned" },
  { status: "in_progress", label: "In progress" },
  { status: "paused", label: "Paused" },
  { status: "completed", label: "Completed" }
];

export function PlanForm({ initial, onClose, onSaved }: { initial: Activity | null; onClose: () => void; onSaved: (a: Activity) => void }) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [status, setStatus] = useState<ActivityStatus>(initial?.status ?? "planned");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) { setError("Give the plan a title."); return; }
    setBusy(true); setError(null);
    try {
      const body = { title: title.trim(), notes: notes.trim(), status };
      const data = initial
        ? await api<{ activity: Activity }>(`/activities/${initial.id}`, { method: "PATCH", body })
        : await api<{ activity: Activity }>("/activities", { method: "POST", body });
      onSaved(data.activity);
    } catch (err) { setError(err instanceof ApiError ? err.message : "Could not save the plan."); setBusy(false); }
  }

  return (
    <Modal title={initial ? "Edit plan" : "New plan or project"} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        {error && <Notice tone="error">{error}</Notice>}
        <label className="field">Title
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={180} required />
        </label>
        <label className="field">Notes <span className="muted">(optional)</span>
          <textarea className="textarea" rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
          <small className="muted">{notes.length}/2000. While a plan isn’t completed, its title and notes are sent to the AI provider as chat context.</small>
        </label>
        <label className="field">Status
          <select className="select" value={status} onChange={(e) => setStatus(e.target.value as ActivityStatus)}>
            {PLAN_COLUMNS.map((c) => <option key={c.status} value={c.status}>{c.label}</option>)}
          </select>
        </label>
        <div className="row end">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? <Spinner /> : "Save plan"}</button>
        </div>
      </form>
    </Modal>
  );
}
