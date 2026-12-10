import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Loader2, X } from "lucide-react";

export const Spinner = ({ label }: { label?: string }) => (
  <span className="spinner-wrap" role="status"><Loader2 className="spin" size={18} aria-hidden />{label && <span>{label}</span>}</span>
);

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon">{icon}</div>}
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function PageHead({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div><h1>{title}</h1>{subtitle && <p className="muted">{subtitle}</p>}</div>
      {actions && <div className="row">{actions}</div>}
    </header>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn" | "error"; children: ReactNode }) {
  return <div className={`notice notice-${tone}`} role={tone === "error" ? "alert" : undefined}>{children}</div>;
}

/** Accessible modal: closes on Escape or backdrop click, focuses the first field, restores focus on close. */
export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const root = ref.current;
    const field = root?.querySelector<HTMLElement>(".modal-body input:not([type=file]):not([type=checkbox]), .modal-body textarea, .modal-body select");
    (field ?? root?.querySelector<HTMLElement>(".modal-foot .btn.primary") ?? root?.querySelector<HTMLElement>(".modal-foot .btn"))?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeRef.current(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); previous?.focus?.(); };
  }, []);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="modal-head"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmDialog({ title, children, confirmLabel, danger, onConfirm, onCancel }: {
  title: string; children: ReactNode; confirmLabel: string; danger?: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <Modal title={title} onClose={onCancel} footer={
      <>
        <button className="btn ghost" onClick={onCancel}>Cancel</button>
        <button className={`btn ${danger ? "danger" : "primary"}`} onClick={onConfirm}>{confirmLabel}</button>
      </>
    }>
      <div className="stack">{children}</div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ switch */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={`switch ${checked ? "on" : ""}`}
      onClick={(e) => { e.stopPropagation(); onChange(!checked); }}><i /></button>
  );
}

/* -------------------------------------------------------------------- menu */
/** Small popover menu rendered in a portal and positioned next to `anchor`. Closes on outside click, Escape, page scroll or resize. */
export function Menu({ anchor, onClose, children, side = "bottom", align = "start" }: {
  anchor: HTMLElement; onClose: () => void; children: ReactNode; side?: "top" | "bottom"; align?: "start" | "end";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; height: number } | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const a = anchor.getBoundingClientRect(), m = { width: el.offsetWidth, height: el.offsetHeight };
    const gap = 6, pad = 8;
    const above = a.top - gap - pad, below = window.innerHeight - a.bottom - gap - pad;
    // Prefer the requested side; fall back to the roomier one, and scroll inside the menu only if neither fits.
    const placeTop = side === "top" ? (m.height <= above || above >= below) : !(m.height <= below || below >= above);
    const height = Math.min(m.height, placeTop ? above : below);
    const top = placeTop ? a.top - gap - height : a.bottom + gap;
    let left = align === "end" ? a.right - m.width : a.left;
    left = Math.min(Math.max(pad, left), window.innerWidth - m.width - pad);
    setPos({ top, left, height });
  }, [anchor, side, align]);

  useEffect(() => {
    const items = () => Array.from(ref.current?.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)") ?? []);
    items()[0]?.focus();
    const down = (e: MouseEvent) => { const t = e.target as Node; if (!ref.current?.contains(t) && !anchor.contains(t)) closeRef.current(); };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { closeRef.current(); anchor.focus(); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const list = items(); if (!list.length) return;
        const i = list.indexOf(document.activeElement as HTMLElement);
        list[(i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length].focus();
      }
    };
    const dismiss = () => closeRef.current();
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && ref.current?.contains(e.target)) return;
      dismiss();
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key);
      window.removeEventListener("resize", dismiss); window.removeEventListener("scroll", onScroll, true);
    };
  }, [anchor]);

  return createPortal(
    <div ref={ref} className="menu" role="menu" style={pos ? { top: pos.top, left: pos.left, maxHeight: pos.height } : { top: 0, left: 0, visibility: "hidden" }}>{children}</div>,
    document.body
  );
}

export function MenuItem({ icon, children, hint, danger, onClick, disabled }: {
  icon?: ReactNode; children: ReactNode; hint?: string; danger?: boolean; onClick: () => void; disabled?: boolean;
}) {
  return (
    <button role="menuitem" className={`menu-item ${danger ? "danger" : ""}`} onClick={onClick} disabled={disabled}>
      <span className="mi-icon" aria-hidden>{icon}</span>
      <span className="mi-text">{children}{hint && <small>{hint}</small>}</span>
    </button>
  );
}

export function MenuToggle({ icon, children, hint, checked, onChange, disabled }: {
  icon?: ReactNode; children: ReactNode; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean;
}) {
  return (
    <button role="menuitemcheckbox" aria-checked={checked} className="menu-item" disabled={disabled} onClick={() => onChange(!checked)}>
      <span className="mi-icon" aria-hidden>{icon}</span>
      <span className="mi-text">{children}{hint && <small>{hint}</small>}</span>
      <span className={`switch ${checked ? "on" : ""}`} aria-hidden><i /></span>
    </button>
  );
}

export const MenuSep = () => <div className="menu-sep" role="separator" />;
export const MenuLabel = ({ children }: { children: ReactNode }) => <div className="menu-label">{children}</div>;
