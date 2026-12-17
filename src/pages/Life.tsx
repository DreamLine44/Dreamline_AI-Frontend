import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, Brain, CalendarDays, Pencil, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../lib/api";
import type { LifeMemory, LifeMemoryCategory } from "../lib/types";
import { timeAgo } from "../lib/format";
import { useToast } from "../context/ToastContext";
import { ConfirmDialog, EmptyState, Modal, Notice, PageHead, Spinner } from "../components/ui";

const CATEGORIES: { id: LifeMemoryCategory; label: string }[] = [
  { id: "profile", label: "About me" },
  { id: "social", label: "Social profile" },
  { id: "value", label: "Values" },
  { id: "preference", label: "Preferences" },
  { id: "experience", label: "Experience" },
  { id: "health", label: "Health" },
  { id: "hygiene", label: "Hygiene" },
  { id: "activity", label: "Daily activity" },
  { id: "purchase", label: "Purchase" },
  { id: "ledger", label: "Money ledger" },
  { id: "milestone", label: "Milestone" },
  { id: "dream", label: "Dream" },
  { id: "goal", label: "Goal" },
  { id: "plan", label: "Plan" },
  { id: "reflection", label: "Reflection" }
];

export default function Life() {
  const toast = useToast();
  const [memories, setMemories] = useState<LifeMemory[] | null>(null);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [editing, setEditing] = useState<LifeMemory | null>(null);
  const [removing, setRemoving] = useState<LifeMemory | null>(null);

  const load = useCallback(async () => {
    try {
      const page = await api<{ memories: LifeMemory[]; nextBefore: string | null }>("/life/memories?limit=50");
      setMemories(page.memories);
      setNextBefore(page.nextBefore);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load My Life memories.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function loadMore() {
    if (!nextBefore || loadingMore) return;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({ limit: "50", before: nextBefore });
      const page = await api<{ memories: LifeMemory[]; nextBefore: string | null }>(`/life/memories?${params}`);
      setMemories((current) => [...(current ?? []), ...page.memories]);
      setNextBefore(page.nextBefore);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Could not load more memories.");
    } finally {
      setLoadingMore(false);
    }
  }

  async function remove() {
    if (!removing) return;
    try {
      await api(`/life/memories/${removing.id}`, { method: "DELETE" });
      setMemories((current) => current?.filter((item) => item.id !== removing.id) ?? null);
      toast.success("Memory deleted.");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Could not delete the memory.");
    } finally {
      setRemoving(null);
    }
  }

  function saved(memory: LifeMemory) {
    setMemories((current) => {
      const remaining = (current ?? []).filter((item) => item.id !== memory.id);
      return [memory, ...remaining];
    });
    setEditing(null);
    toast.success("My Life memory saved.");
  }

  return (
    <div className="page life-page">
      <PageHead
        title="Saved memories"
        subtitle="Review and manage the personal details you have shared in My Life."
        actions={
          <Link className="btn primary" to="/life"><ArrowLeft size={17} /> Back to My Life Guide</Link>
        }
      />
      <Notice>
        Personal details you write in My Life Guide—including identity, confirmed social profiles, health, hygiene, daily activities, places visited, purchases, and personal ledger notes—are automatically saved here with the time they were recorded and may be used for future Life Guide replies.
        They are not taken from your ordinary chats. Relevant saved details are sent to the AI service used by the app when you use the guide;
        DreamLine does not fine-tune AI models on them, and the service’s own data-handling terms still apply.
        Review, edit, or delete memories at any time. Passwords, card details, and apparent bank or account identifiers are not copied into this memory list.
      </Notice>
      <div className="row wrap life-links">
        <span className="small muted"><Brain size={15} /> Your saved details can help the guide understand your background, values, skills, and plans.</span>
        <Link className="link" to="/plans">Manage tracked plans</Link>
      </div>
      {error && <Notice tone="error">{error} <button className="link" onClick={() => void load()}>Try again</button></Notice>}
      {!memories && !error && <Spinner label="Loading your memories" />}
      {memories?.length === 0 && (
        <EmptyState
          icon={<Brain size={26} />}
          title="Your Life Guide memories will appear here"
          action={<Link className="btn primary" to="/life">Start a conversation</Link>}
        >
          Tell the guide about yourself naturally, including health, routines, activities, places you visit, purchases, or money you earn and spend. Personal details are saved automatically with their logged date and time; you can edit or remove them here.
        </EmptyState>
      )}
      {memories && memories.length > 0 && (
        <section className="life-memory-grid" aria-label="Saved life memories">
          {memories.map((memory) => {
            const loggedAt = new Date(memory.createdAt);
            return <article key={memory.id} className="life-memory">
              <div className="row wrap life-memory-head">
                <span className="pill">{CATEGORIES.find(({ id }) => id === memory.category)?.label ?? memory.category}</span>
                {memory.occurredAt && <span className="small muted"><CalendarDays size={14} /> {new Date(`${memory.occurredAt}T00:00:00`).toLocaleDateString()}</span>}
              </div>
              <h2>{memory.title}</h2>
              <p>{memory.content}</p>
              {memory.tags.length > 0 && <div className="row wrap">{memory.tags.map((tag) => <span className="life-tag" key={tag}>{tag}</span>)}</div>}
              <div className="row life-memory-foot">
                <span className="small muted">
                  Logged {Number.isFinite(loggedAt.getTime()) ? loggedAt.toLocaleString() : "time unavailable"}
                  {memory.updatedAt !== memory.createdAt && ` · Updated ${timeAgo(memory.updatedAt)}`}
                </span>
                <span className="grow" />
                <button className="icon-btn" onClick={() => setEditing(memory)} aria-label={`Edit ${memory.title}`}><Pencil size={16} /></button>
                <button className="icon-btn" onClick={() => setRemoving(memory)} aria-label={`Delete ${memory.title}`}><Trash2 size={16} /></button>
              </div>
            </article>;
          })}
        </section>
      )}
      {nextBefore && <button className="btn block" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? <Spinner label="Loading more memories" /> : "Load older memories"}</button>}
      {editing && <MemoryForm initial={editing} onClose={() => setEditing(null)} onSaved={saved} />}
      {removing && (
        <ConfirmDialog title="Delete this memory?" confirmLabel="Delete memory" danger onConfirm={remove} onCancel={() => setRemoving(null)}>
          <p>“{removing.title}” will be permanently deleted and will no longer be used to personalize life-planning replies.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function MemoryForm({ initial, onClose, onSaved }: {
  initial: LifeMemory;
  onClose: () => void;
  onSaved: (memory: LifeMemory) => void;
}) {
  const toast = useToast();
  const [title, setTitle] = useState(initial?.title ?? "");
  const [content, setContent] = useState(initial?.content ?? "");
  const [category, setCategory] = useState<LifeMemoryCategory>(initial?.category ?? "reflection");
  const [occurredAt, setOccurredAt] = useState(initial?.occurredAt ?? "");
  const [tags, setTags] = useState(initial?.tags.join(", ") ?? "");
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    const body = {
      title,
      content,
      category,
      occurredAt: occurredAt || null,
      tags: tags.split(",").map((tag) => tag.trim()).filter(Boolean)
    };
    try {
      const result = await api<{ memory: LifeMemory }>(`/life/memories/${initial.id}`, { method: "PATCH", body });
      onSaved(result.memory);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Could not save this memory.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="Edit My Life memory" onClose={onClose} wide footer={
      <>
        <button className="btn ghost" type="button" onClick={onClose} disabled={saving}>Cancel</button>
        <button className="btn primary" type="submit" form="life-memory-form" disabled={saving || !title.trim() || !content.trim()}>
          {saving ? <Spinner label="Saving" /> : "Save changes"}
        </button>
      </>
    }>
      <form id="life-memory-form" className="stack" onSubmit={submit}>
        <label className="field">Title
          <input className="input" value={title} maxLength={120} required onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label className="field">Category
          <select className="select" value={category} onChange={(event) => setCategory(event.target.value as LifeMemoryCategory)}>
            {CATEGORIES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <label className="field">What would you like DreamLine AI to remember?
          <textarea className="textarea" rows={6} value={content} maxLength={32000} required
            onChange={(event) => setContent(event.target.value)} placeholder="Write the context that will help you later." />
          <small className="muted">{content.length}/32000 characters. Avoid adding passwords or other secrets.</small>
        </label>
        <div className="row wrap">
          <label className="field life-date-field">When did this happen? <input className="input" type="date" value={occurredAt} onChange={(event) => setOccurredAt(event.target.value)} /></label>
          <label className="field grow">Tags <input className="input" value={tags} onChange={(event) => setTags(event.target.value)}
            placeholder="Optional, comma-separated" aria-describedby="life-tag-help" /></label>
        </div>
        <small id="life-tag-help" className="muted">Up to 8 tags, 40 characters each.</small>
      </form>
    </Modal>
  );
}
