import { useState } from "react";
import { Brain, Check, Copy, FileText, Pencil, RotateCcw, Trash2, Volume2, VolumeX } from "lucide-react";
import type { TurnResult } from "../lib/types";
import { usePrefs } from "../context/PreferencesContext";
import Markdown from "./Markdown";
import { Logo } from "./Logo";
import SourcesDropdown from "./SourcesDropdown";
import { ConfirmDialog } from "./ui";

export interface UiMessage {
  key: string;
  role: "user" | "assistant";
  content: string;
  state?: "streaming" | "error" | "stopped";
  meta?: TurnResult;
}

const ATTACHED = /^\[Attached file: (.+)\]$/;

/** The server stores attachments as "[Attached file: name]" lines. Show them as chips instead of raw text. */
export function splitAttachments(content: string): { text: string; names: string[] } {
  const names: string[] = [];
  const text = content.split("\n").filter((line) => {
    const m = ATTACHED.exec(line.trim());
    if (m) { names.push(m[1]); return false; }
    return true;
  }).join("\n").trim();
  return { text, names };
}

export default function MessageView({ message, onEdit, onDelete, onRetry, onDismiss, onSpeak, onStopSpeaking, onRemember, speaking }: {
  message: UiMessage;
  /** Called with corrected text for the saved user message. */
  onEdit?: (text: string) => void;
  onDelete?: () => void;
  onRetry?: () => void;
  onDismiss?: () => void;
  onSpeak?: () => void;
  onStopSpeaking?: () => void;
  onRemember?: (content: string) => void;
  speaking?: boolean;
}) {
  const { prefs } = usePrefs();
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const mine = message.role === "user";
  const { text, names } = mine ? splitAttachments(message.content) : { text: message.content, names: [] as string[] };

  async function copy() {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ }
  }
  function startEdit() { setDraft(text); setEditing(true); }
  function cancelEdit() { setEditing(false); }
  function saveEdit() {
    const next = draft.trim();
    if (!next || !onEdit) return;
    setEditing(false);
    onEdit(names.length ? `${next}\n\n${names.map((name) => `[Attached file: ${name}]`).join("\n")}` : next);
  }

  const model = message.meta?.model;
  const sources = message.meta?.sources ?? [];
  const settled = message.state !== "streaming";
  const failed = message.state === "error" || message.state === "stopped";

  return (
    <article className={`msg ${mine ? "user" : "assistant"} ${message.state ?? ""}`}>
      {!mine && <span className="msg-avatar" aria-hidden><Logo size={26} /></span>}
      <div className="msg-main">
        {mine && names.length > 0 && (
          <ul className="msg-files">{names.map((n, i) => <li key={`${n}-${i}`} className="file-chip"><FileText size={14} /> {n}</li>)}</ul>
        )}

        {editing ? (
          <div className="msg-edit">
            <textarea className="textarea" autoFocus value={draft} rows={Math.min(10, Math.max(2, draft.split("\n").length))}
              aria-label="Edit your message" onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") { e.preventDefault(); cancelEdit(); }
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveEdit(); }
              }} />
            <p className="small muted">
              This updates the saved user message. Later assistant replies will not be regenerated.
              {names.length > 0 ? " Attachments are not sent again." : ""}
            </p>
            <div className="row end">
              <button className="btn ghost sm" onClick={cancelEdit}>Cancel</button>
              <button className="btn primary sm" onClick={saveEdit} disabled={!draft.trim()}>Send edited message</button>
            </div>
          </div>
        ) : (text || !mine) && (
          <div className="bubble">
            {mine ? <p className="plain">{text}</p>
              : message.state === "streaming" && !message.content ? <span className="typing" aria-label="Assistant is typing"><i /><i /><i /></span>
              : message.state === "error" ? <p className="plain">{message.content}</p>
              : <Markdown>{message.content}</Markdown>}
          </div>
        )}

        {settled && !editing && (
          <div className="msg-foot">
            {text && <button className="icon-btn sm" onClick={copy} aria-label="Copy message" title="Copy">{copied ? <Check size={15} /> : <Copy size={15} />}</button>}
            {mine && onRemember && text && text.length <= 3000 && (
              <button className="icon-btn sm" onClick={() => onRemember(text)} aria-label="Save message to My Life" title="Save to My Life"><Brain size={15} /></button>
            )}
            {mine && onEdit && text && <button className="icon-btn sm" onClick={startEdit} aria-label="Edit message" title="Edit"><Pencil size={15} /></button>}
            {mine && onDelete && <button className="icon-btn sm" onClick={() => setConfirmDelete(true)} aria-label="Delete message" title="Delete"><Trash2 size={15} /></button>}
            {!mine && failed && onRetry && <button className="btn ghost sm" onClick={onRetry}><RotateCcw size={14} /> Try again</button>}
            {!mine && !failed && text && onSpeak && (
              <button className="icon-btn sm" onClick={speaking ? onStopSpeaking : onSpeak}
                aria-label={speaking ? "Stop speaking this reply" : "Read this reply aloud"}
                title={speaking ? "Stop speaking" : "Read aloud"}>
                {speaking ? <VolumeX size={15} /> : <Volume2 size={15} />}
              </button>
            )}
            {!mine && failed && onDismiss && <button className="btn ghost sm" onClick={onDismiss}><Trash2 size={14} /> Remove</button>}
            {!mine && prefs.showModel && model && <span className="small muted">{model.displayName ?? model.id}{message.meta?.routing?.fallbackUsed ? " · backup model used" : ""}</span>}
          </div>
        )}
        {!mine && settled && !failed && sources.length > 0 && <SourcesDropdown sources={sources} />}
      </div>
      {confirmDelete && onDelete && (
        <ConfirmDialog title="Delete this message?" confirmLabel="Delete message" danger
          onConfirm={() => { setConfirmDelete(false); onDelete(); }}
          onCancel={() => setConfirmDelete(false)}>
          <p>This message will be permanently removed from the conversation.</p>
        </ConfirmDialog>
      )}
    </article>
  );
}
