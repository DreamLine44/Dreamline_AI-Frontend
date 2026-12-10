import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { api, ApiError } from "../lib/api";
import type { Activity, ActivityStatus } from "../lib/types";
import { timeAgo } from "../lib/format";
import { useToast } from "../context/ToastContext";
import { ConfirmDialog, EmptyState, Notice, PageHead, Spinner } from "../components/ui";
import { PLAN_COLUMNS as COLUMNS, PlanForm } from "../components/PlanForm";

const LABEL = Object.fromEntries(COLUMNS.map((c) => [c.status, c.label])) as Record<ActivityStatus, string>;

export default function Plans() {
  const toast = useToast();
  const [items, setItems] = useState<Activity[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Activity | "new" | null>(null);
  const [removing, setRemoving] = useState<Activity | null>(null);

  const load = useCallback(async () => {
    try { setItems((await api<{ activities: Activity[] }>("/activities")).activities); setError(null); }
    catch (e) { setError(e instanceof ApiError ? e.message : "Could not load your plans."); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function move(item: Activity, status: ActivityStatus) {
    const before = items;
    setItems((list) => list?.map((a) => (a.id === item.id ? { ...a, status } : a)) ?? null);
    try { await api(`/activities/${item.id}`, { method: "PATCH", body: { status } }); }
    catch (e) { setItems(before); toast.error(e instanceof ApiError ? e.message : "Could not update the status."); }
  }

  async function remove() {
    if (!removing) return;
    try {
      await api(`/activities/${removing.id}`, { method: "DELETE" });
      setItems((list) => list?.filter((a) => a.id !== removing.id) ?? null);
      toast.success("Plan deleted.");
    } catch (e) { toast.error(e instanceof ApiError ? e.message : "Could not delete the plan."); }
    setRemoving(null);
  }

  return (
    <div className="page">
      <PageHead title="Plans" subtitle="Track what you're working on. Active items give the assistant context in your chats."
        actions={<button className="btn primary" onClick={() => setEditing("new")}><Plus size={18} /> New plan</button>} />
      {error && <Notice tone="error">{error}</Notice>}
      {!items && !error && <Spinner label="Loading plans" />}
      {items && items.length === 0 && (
        <EmptyState title="No plans yet" action={<button className="btn primary" onClick={() => setEditing("new")}>Add your first plan</button>}>
          Add a plan or project and the assistant can use it when you chat.
        </EmptyState>
      )}
      {items && items.length > 0 && (
        <div className="board">
          {COLUMNS.map(({ status, label }) => {
            const column = items.filter((a) => a.status === status);
            return (
              <section key={status} className="column" aria-label={label}>
                <h2>{label} <span className="count">{column.length}</span></h2>
                {column.map((a) => (
                  <article key={a.id} className="plan">
                    <h3>{a.title}</h3>
                    {a.notes && <p className="muted clamp">{a.notes}</p>}
                    <span className="small muted">Updated {timeAgo(a.updatedAt)}</span>
                    <div className="plan-foot">
                      <select className="select sm" value={a.status} onChange={(e) => move(a, e.target.value as ActivityStatus)} aria-label={`Status of ${a.title}`}>
                        {COLUMNS.map((c) => <option key={c.status} value={c.status}>{c.label}</option>)}
                      </select>
                      <button className="icon-btn" onClick={() => setEditing(a)} aria-label={`Edit ${a.title}`}><Pencil size={16} /></button>
                      <button className="icon-btn" onClick={() => setRemoving(a)} aria-label={`Delete ${a.title}`}><Trash2 size={16} /></button>
                    </div>
                  </article>
                ))}
                {column.length === 0 && <p className="small muted column-empty">Nothing {LABEL[status].toLowerCase()}.</p>}
              </section>
            );
          })}
        </div>
      )}
      {editing && <PlanForm initial={editing === "new" ? null : editing} onClose={() => setEditing(null)}
        onSaved={(saved) => {
          setItems((list) => {
            const rest = (list ?? []).filter((a) => a.id !== saved.id);
            return [saved, ...rest];
          });
          setEditing(null); toast.success("Plan saved.");
        }} />}
      {removing && (
        <ConfirmDialog title="Delete this plan?" confirmLabel="Delete" danger onConfirm={remove} onCancel={() => setRemoving(null)}>
          <p>“{removing.title}” will be removed permanently.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
