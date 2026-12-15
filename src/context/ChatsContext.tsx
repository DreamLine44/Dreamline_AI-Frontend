import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useMatch, useNavigate } from "react-router-dom";
import { api, ApiError } from "../lib/api";
import type { Conversation } from "../lib/types";
import { useAuth } from "./AuthContext";
import { useToast } from "./ToastContext";
import { ConfirmDialog, Modal } from "../components/ui";

interface ChatsValue {
  conversations: Conversation[];
  loading: boolean;
  hasMore: boolean;
  bulkArchivedCount: number;
  loadMore: () => Promise<void>;
  touch: (c: Conversation | null | undefined) => void;
  askRename: (c: Conversation) => void;
  askDelete: (c: Conversation) => void;
  updateFlags: (c: Conversation, flags: { archived?: boolean; pinned?: boolean }) => Promise<Conversation>;
  clearArchiveUndo: () => void;
  archiveAll: () => Promise<{ archived: number; failed: number }>;
  undoArchiveAll: () => Promise<{ restored: number; failed: number }>;
  deleteAll: () => Promise<{ deleted: number; failed: number }>;
}
const Ctx = createContext<ChatsValue | null>(null);
type Page = { conversations: Conversation[]; nextBefore: string | null };
type ArchiveUndoUpdate = string[] | ((ids: string[]) => string[]);

function readArchiveUndo(key: string) {
  try {
    const saved = localStorage.getItem(key);
    const ids: unknown = saved ? JSON.parse(saved) : [];
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** Owns the conversation list so the sidebar and the chat screen stay in sync. Also renders the rename/delete dialogs. */
export function ChatsProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const lifeOpen = useMatch("/life/chat/:id");
  const open = useMatch("/chat/:id") ?? lifeOpen;
  const archiveUndoKey = `dreamline.archiveUndo.${user?.id ?? "unknown"}`;
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [archiveUndo, setArchiveUndo] = useState(() => ({
    key: archiveUndoKey,
    ids: readArchiveUndo(archiveUndoKey)
  }));
  const bulkArchivedIds = archiveUndo.key === archiveUndoKey ? archiveUndo.ids : [];
  const setBulkArchivedIds = useCallback((update: ArchiveUndoUpdate) => {
    setArchiveUndo((previous) => {
      const currentIds = previous.key === archiveUndoKey ? previous.ids : [];
      return {
        key: archiveUndoKey,
        ids: typeof update === "function" ? update(currentIds) : update
      };
    });
  }, [archiveUndoKey]);
  const [renaming, setRenaming] = useState<Conversation | null>(null);
  const [deleting, setDeleting] = useState<Conversation | null>(null);

  const leaveOpenConversation = useCallback(() => {
    if (!open?.params.id) return;
    if (lifeOpen?.params.id === open.params.id) {
      try { localStorage.removeItem(`dreamline.life.conversation.${user?.id ?? "unknown"}`); }
      catch { toast.error("Could not clear the saved Life Guide conversation from this browser."); }
      navigate("/life");
    } else {
      navigate("/chat");
    }
  }, [lifeOpen?.params.id, navigate, open?.params.id, toast, user?.id]);

  const load = useCallback(async (before?: string) => {
    try {
      const q = new URLSearchParams({ limit: "30", ...(before ? { before } : {}) });
      const data = await api<Page>(`/conversations?${q}`);
      setConversations((prev) => (before ? [...prev, ...data.conversations.filter((c) => !prev.some((p) => p.id === c.id))] : data.conversations));
      setNextBefore(data.nextBefore);
    } catch (e) { toast.error(e instanceof ApiError ? e.message : "Could not load conversations."); }
    finally { setLoading(false); }
  }, [toast]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (archiveUndo.key !== archiveUndoKey) {
      setArchiveUndo({ key: archiveUndoKey, ids: readArchiveUndo(archiveUndoKey) });
    }
  }, [archiveUndo.key, archiveUndoKey]);
  useEffect(() => {
    if (archiveUndo.key !== archiveUndoKey) return;
    try {
      if (archiveUndo.ids.length) localStorage.setItem(archiveUndoKey, JSON.stringify(archiveUndo.ids));
      else localStorage.removeItem(archiveUndoKey);
    } catch { toast.error("Could not save the archive undo list in this browser."); }
  }, [archiveUndo, archiveUndoKey, toast]);

  const touch = useCallback((c: Conversation | null | undefined) => {
    if (c) setConversations((prev) => c.archived
      ? prev.filter((p) => p.id !== c.id)
      : [c, ...prev.filter((p) => p.id !== c.id)]);
  }, []);

  const updateFlags = useCallback(async (conversation: Conversation, flags: { archived?: boolean; pinned?: boolean }) => {
    const data = await api<{ conversation: Conversation }>(`/conversations/${conversation.id}/flags`, {
      method: "PATCH",
      body: flags
    });
    const updated = data.conversation;
    setConversations((prev) => updated.archived
      ? prev.filter((item) => item.id !== updated.id)
      : [updated, ...prev.filter((item) => item.id !== updated.id)]);
    if (!updated.archived) {
      setBulkArchivedIds((previous) => previous.filter((id) => id !== updated.id));
    }
    if (updated.archived && open?.params.id === updated.id) leaveOpenConversation();
    return updated;
  }, [leaveOpenConversation, open?.params.id, setBulkArchivedIds]);

  const clearArchiveUndo = useCallback(() => setBulkArchivedIds([]), [setBulkArchivedIds]);

  const archiveAll = useCallback(async () => {
    const conversationsToArchive: Conversation[] = [];
    let cursor: string | undefined;
    do {
      const q = new URLSearchParams({ limit: "50", ...(cursor ? { before: cursor } : {}) });
      const page = await api<Page>(`/conversations?${q}`);
      conversationsToArchive.push(...page.conversations);
      cursor = page.nextBefore ?? undefined;
    } while (cursor);

    const successful: string[] = [];
    let failed = 0;
    for (let index = 0; index < conversationsToArchive.length; index += 5) {
      const batch = conversationsToArchive.slice(index, index + 5);
      const outcomes = await Promise.allSettled(batch.map((conversation) =>
        api(`/conversations/${conversation.id}/flags`, { method: "PATCH", body: { archived: true } })
      ));
      outcomes.forEach((outcome, offset) => {
        if (outcome.status === "fulfilled") successful.push(batch[offset].id);
        else failed += 1;
      });
    }
    if (successful.length) setBulkArchivedIds(successful);
    setConversations((previous) => previous.filter((conversation) => !successful.includes(conversation.id)));
    if (open?.params.id && successful.includes(open.params.id)) leaveOpenConversation();
    await load();
    window.dispatchEvent(new Event("dreamline:conversations-changed"));
    return { archived: successful.length, failed };
  }, [leaveOpenConversation, load, open?.params.id, setBulkArchivedIds]);

  const undoArchiveAll = useCallback(async () => {
    const ids = bulkArchivedIds;
    let restored = 0;
    const failedIds: string[] = [];
    for (let index = 0; index < ids.length; index += 5) {
      const batch = ids.slice(index, index + 5);
      const outcomes = await Promise.allSettled(batch.map((id) =>
        api(`/conversations/${id}/flags`, { method: "PATCH", body: { archived: false } })
      ));
      outcomes.forEach((outcome, offset) => {
        if (outcome.status === "fulfilled") restored += 1;
        else failedIds.push(batch[offset]);
      });
    }
    setBulkArchivedIds(failedIds);
    await load();
    window.dispatchEvent(new Event("dreamline:conversations-changed"));
    return { restored, failed: failedIds.length };
  }, [bulkArchivedIds, load, setBulkArchivedIds]);

  async function rename(title: string) {
    if (!renaming) return;
    try {
      const d = await api<{ conversation: Conversation }>(`/conversations/${renaming.id}`, { method: "PATCH", body: { title } });
      setConversations((prev) => d.conversation.archived
        ? prev.filter((c) => c.id !== d.conversation.id)
        : prev.map((c) => (c.id === d.conversation.id ? d.conversation : c)));
      setRenaming(null);
    } catch (e) { toast.error(e instanceof ApiError ? e.message : "Could not rename."); }
  }

  async function remove() {
    if (!deleting) return;
    const target = deleting;
    setDeleting(null);
    try {
      await api(`/conversations/${target.id}`, { method: "DELETE" });
      setConversations((prev) => prev.filter((c) => c.id !== target.id));
      setBulkArchivedIds((previous) => previous.filter((id) => id !== target.id));
      if (open?.params.id === target.id) leaveOpenConversation();
      window.dispatchEvent(new Event("dreamline:conversations-changed"));
      toast.success("Conversation deleted.");
    } catch (e) { toast.error(e instanceof ApiError ? e.message : "Could not delete."); }
  }

  // The API has no bulk delete, so this lists every conversation and removes them a few at a time.
  const deleteAll = useCallback(async () => {
    const ids: string[] = [];
    for (const archived of [false, true]) {
      let cursor: string | undefined;
      do {
        const q = new URLSearchParams({ limit: "50", archived: String(archived), ...(cursor ? { before: cursor } : {}) });
        const page = await api<Page>(`/conversations?${q}`);
        ids.push(...page.conversations.map((c) => c.id));
        cursor = page.nextBefore ?? undefined;
      } while (cursor);
    }
    let failed = 0;
    const failedIds: string[] = [];
    for (let i = 0; i < ids.length; i += 5) {
      const batch = ids.slice(i, i + 5);
      const results = await Promise.allSettled(batch.map((id) => api(`/conversations/${id}`, { method: "DELETE" })));
      const failedBatchIds = results.flatMap((result, index) => result.status === "rejected" ? [batch[index]] : []);
      failedIds.push(...failedBatchIds);
      failed += failedBatchIds.length;
    }
    setBulkArchivedIds((previous) => previous.filter((id) => failedIds.includes(id)));
    if (open?.params.id && ids.includes(open.params.id) && !failedIds.includes(open.params.id)) {
      leaveOpenConversation();
    }
    await load();
    window.dispatchEvent(new Event("dreamline:conversations-changed"));
    return { deleted: ids.length - failed, failed };
  }, [leaveOpenConversation, load, open?.params.id, setBulkArchivedIds]);

  const value = useMemo<ChatsValue>(() => ({
    conversations, loading, hasMore: nextBefore !== null, bulkArchivedCount: bulkArchivedIds.length,
    loadMore: async () => { if (nextBefore) await load(nextBefore); },
    touch, askRename: setRenaming, askDelete: setDeleting, updateFlags, clearArchiveUndo, archiveAll, undoArchiveAll, deleteAll
  }), [conversations, loading, nextBefore, bulkArchivedIds.length, load, touch, updateFlags, clearArchiveUndo, archiveAll, undoArchiveAll, deleteAll]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {renaming && <RenameDialog conversation={renaming} onClose={() => setRenaming(null)} onSave={rename} />}
      {deleting && (
        <ConfirmDialog title="Delete this conversation?" confirmLabel="Delete" danger onConfirm={remove} onCancel={() => setDeleting(null)}>
          <p>“{deleting.title}” and all of its messages will be removed permanently.</p>
        </ConfirmDialog>
      )}
    </Ctx.Provider>
  );
}

function RenameDialog({ conversation, onClose, onSave }: { conversation: Conversation; onClose: () => void; onSave: (t: string) => void }) {
  const [title, setTitle] = useState(conversation.title);
  return (
    <Modal title="Rename conversation" onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (title.trim()) onSave(title.trim()); }}>
        <label className="field">Title<input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} /></label>
        <div className="row end"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!title.trim()}>Save</button></div>
      </form>
    </Modal>
  );
}

export function useChats() {
  const value = useContext(Ctx);
  if (!value) throw new Error("useChats must be used inside ChatsProvider");
  return value;
}
