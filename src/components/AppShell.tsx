import { useEffect, useMemo, useRef, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  Archive, ArchiveRestore, Brain, Check, ChevronsUpDown, ClipboardList, FileSearch, Globe2, ImagePlus, LogOut, Map as MapIcon, Menu as MenuIcon, MessageSquarePlus, Monitor, Moon,
  MoreHorizontal, PanelLeftClose, PanelLeftOpen, Pencil, Pin, Search, Settings, ShieldCheck, Sun, Trash2, X
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useChats } from "../context/ChatsContext";
import { usePrefs } from "../context/PreferencesContext";
import { useTheme, type ThemeChoice } from "../context/ThemeContext";
import { groupByDate } from "../lib/format";
import { api, ApiError } from "../lib/api";
import type { Conversation, Message } from "../lib/types";
import { Logo } from "./Logo";
import { Menu, MenuItem, MenuLabel, MenuSep, Spinner } from "./ui";
import { useToast } from "../context/ToastContext";

interface SearchResult { conversation: Conversation; message: Message | null; snippet: string }

const TOOLS = [
  { to: "/plans", label: "Plans", icon: ClipboardList },
  { to: "/life", label: "My Life", icon: Brain },
  { to: "/research", label: "Research", icon: FileSearch },
  { to: "/nearby", label: "Nearby", icon: Globe2 },
  { to: "/nearby?map=1", label: "Map", icon: MapIcon },
  { to: "/images", label: "Images", icon: ImagePlus },
  { to: "/audit", label: "Project audit", icon: ShieldCheck },
  { to: "/settings", label: "Settings", icon: Settings }
];
const THEMES: { id: ThemeChoice; label: string; icon: typeof Sun }[] = [
  { id: "light", label: "Light", icon: Sun }, { id: "dark", label: "Dark", icon: Moon }, { id: "system", label: "System", icon: Monitor }
];

export default function AppShell() {
  const { user, signOut } = useAuth();
  const { theme, setTheme } = useTheme();
  const { prefs, set } = usePrefs();
  const chats = useChats();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [drawer, setDrawer] = useState(false);
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [archivedChats, setArchivedChats] = useState<Conversation[]>([]);
  const [archivedNextBefore, setArchivedNextBefore] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [rowMenu, setRowMenu] = useState<{ el: HTMLElement; chat: Conversation } | null>(null);
  const [accountMenu, setAccountMenu] = useState<HTMLElement | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => setDrawer(false), [location.pathname, location.search]);

  useEffect(() => {
    if (!showArchived) return;
    let active = true;
    api<{ conversations: Conversation[]; nextBefore: string | null }>("/conversations?limit=50&archived=true")
      .then(({ conversations, nextBefore }) => {
        if (active) {
          setArchivedChats(conversations);
          setArchivedNextBefore(nextBefore);
        }
      })
      .catch((error) => { if (active) toast.error(error instanceof ApiError ? error.message : "Could not load archived conversations."); });
    return () => { active = false; };
  }, [showArchived, toast]);

  async function loadMoreArchived() {
    if (!archivedNextBefore) return;
    try {
      const params = new URLSearchParams({ limit: "50", archived: "true", before: archivedNextBefore });
      const { conversations, nextBefore } = await api<{ conversations: Conversation[]; nextBefore: string | null }>(`/conversations?${params}`);
      setArchivedChats((previous) => [...previous, ...conversations.filter((item) => !previous.some((existing) => existing.id === item.id))]);
      setArchivedNextBefore(nextBefore);
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : "Could not load archived conversations.");
    }
  }

  useEffect(() => {
    const text = query.trim();
    if (text.length < 2) { setSearchResults([]); setSearching(false); return; }
    setSearchResults([]);
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const params = new URLSearchParams({ q: text, limit: "30", ...(showArchived ? { archived: "true" } : {}) });
        const result = await api<{ results: SearchResult[] }>(`/conversations/search?${params}`, { signal: controller.signal });
        setSearchResults(result.results);
      } catch (error) {
        if (!controller.signal.aborted) toast.error(error instanceof ApiError ? error.message : "Could not search conversations.");
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, showArchived, toast]);

  useEffect(() => {
    const reloadArchived = () => {
      if (!showArchived) return;
      api<{ conversations: Conversation[]; nextBefore: string | null }>("/conversations?limit=50&archived=true")
        .then(({ conversations, nextBefore }) => { setArchivedChats(conversations); setArchivedNextBefore(nextBefore); })
        .catch((error) => toast.error(error instanceof ApiError ? error.message : "Could not reload archived conversations."));
    };
    window.addEventListener("dreamline:conversations-changed", reloadArchived);
    return () => window.removeEventListener("dreamline:conversations-changed", reloadArchived);
  }, [showArchived, toast]);

  // Ctrl/Cmd+K jumps to chat search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        set({ sidebarCollapsed: false }); setDrawer(true);
        setTimeout(() => searchRef.current?.focus(), 50);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [set]);

  const q = query.trim().toLowerCase();
  const activeMatches = useMemo(() => {
    const source = showArchived ? archivedChats : chats.conversations;
    if (showArchived && q.length < 2) return q ? source.filter((conversation) => conversation.title.toLowerCase().includes(q)) : source;
    const titles = q ? source.filter((c) => c.title.toLowerCase().includes(q)) : source;
    if (q.length < 2) return titles;
    if (showArchived) return searchResults.map((result) => result.conversation);
    return [...titles, ...searchResults.map((result) => result.conversation)
      .filter((conversation) => !titles.some((item) => item.id === conversation.id))];
  }, [showArchived, archivedChats, chats.conversations, q, searchResults]);
  const pinned = useMemo(() => showArchived ? [] : activeMatches.filter((conversation) => conversation.pinned), [activeMatches, showArchived]);
  const groups = useMemo(() => groupByDate(activeMatches.filter((conversation) => showArchived || !conversation.pinned), (c) => c.lastMessageAt ?? c.updatedAt), [activeMatches, showArchived]);

  const collapsed = prefs.sidebarCollapsed;
  let lifeConversationId: string | null = null;
  try { lifeConversationId = localStorage.getItem(`dreamline.life.conversation.${user?.id ?? "unknown"}`); }
  catch { /* Life Guide remains available without browser storage */ }

  return (
    <div className={`shell ${collapsed ? "collapsed" : ""}`}>
      <header className="mobile-bar">
        <button className="icon-btn" onClick={() => setDrawer(true)} aria-label="Open menu"><MenuIcon size={20} /></button>
        <span className="brand"><Logo size={24} /> DreamLine AI</span>
        <span className="grow" />
        <button className="icon-btn" onClick={() => navigate("/chat")} aria-label="New chat"><MessageSquarePlus size={20} /></button>
      </header>

      {collapsed && (
        <button className="icon-btn expand-btn" onClick={() => set({ sidebarCollapsed: false })} aria-label="Show sidebar" title="Show sidebar"><PanelLeftOpen size={19} /></button>
      )}
      {drawer && <div className="scrim" onClick={() => setDrawer(false)} />}

      <aside className={`sidebar ${drawer ? "open" : ""}`} aria-label="Sidebar">
        <div className="sb-top">
          <span className="brand"><Logo /> DreamLine AI</span>
          <button className="icon-btn hide-mobile" onClick={() => set({ sidebarCollapsed: true })} aria-label="Hide sidebar" title="Hide sidebar"><PanelLeftClose size={18} /></button>
          <button className="icon-btn only-mobile" onClick={() => setDrawer(false)} aria-label="Close menu"><X size={18} /></button>
        </div>

        <button className="btn primary block" onClick={() => navigate("/chat")}><MessageSquarePlus size={18} /> New chat</button>

        <nav className="tools" aria-label="Tools">
          {TOOLS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) => (
                isActive && (to !== "/nearby" || location.search !== "?map=1") ? "active" : ""
              )}
            >
              <Icon size={17} aria-hidden /> {label}
            </NavLink>
          ))}
        </nav>

        <label className="sb-search">
          <Search size={15} aria-hidden />
          <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats" aria-label="Search chats"
            onKeyDown={(e) => { if (e.key === "Escape") setQuery(""); }} />
          {query ? <button className="icon-btn sm" onClick={() => setQuery("")} aria-label="Clear search"><X size={14} /></button> : <kbd>⌘K</kbd>}
        </label>

        <div className="sb-chats">
          <div className="archive-toggle">
            <button className={`btn ghost sm ${!showArchived ? "active" : ""}`} onClick={() => setShowArchived(false)}>Chats</button>
            <button className={`btn ghost sm ${showArchived ? "active" : ""}`} onClick={() => setShowArchived(true)}>Archived</button>
          </div>
          {searching && <div className="pad"><Spinner label="Searching messages" /></div>}
          {!showArchived && chats.loading && <div className="pad"><Spinner label="Loading chats" /></div>}
          {!searching && activeMatches.length === 0 && <p className="small muted pad">{showArchived ? "No archived conversations." : q ? `No conversations match “${query}”.` : "Your conversations will appear here."}</p>}
          {pinned.length > 0 && !showArchived && (
            <div className="sb-group">
              <h4>Pinned</h4>
              {pinned.map((conversation) => <ConversationRow key={conversation.id} conversation={conversation} searchResults={searchResults}
                lifeConversationId={lifeConversationId} onMenu={(element) => setRowMenu({ el: element, chat: conversation })} />)}
            </div>
          )}
          {groups.map((g) => (
            <div key={g.label} className="sb-group">
              <h4>{g.label}</h4>
              {g.items.map((conversation) => <ConversationRow key={conversation.id} conversation={conversation} searchResults={searchResults}
                lifeConversationId={lifeConversationId} onMenu={(element) => setRowMenu({ el: element, chat: conversation })} />)}
            </div>
          ))}
          {chats.hasMore && !showArchived && !q && <button className="btn ghost sm block" onClick={() => void chats.loadMore()}>Show older chats</button>}
          {showArchived && archivedNextBefore && <button className="btn ghost sm block" onClick={() => void loadMoreArchived()}>Show older archived chats</button>}
        </div>

        <button className="account" onClick={(e) => setAccountMenu(accountMenu ? null : e.currentTarget)} aria-haspopup="menu" aria-expanded={!!accountMenu}>
          <span className="avatar" aria-hidden>{user?.displayName.slice(0, 1).toUpperCase()}</span>
          <span className="account-text"><strong>{user?.displayName}</strong><small>{user?.email}</small></span>
          <ChevronsUpDown size={16} aria-hidden />
        </button>
      </aside>

      {rowMenu && (
        <Menu anchor={rowMenu.el} onClose={() => setRowMenu(null)} align="end">
          <MenuItem icon={<Pencil size={16} />} onClick={() => { chats.askRename(rowMenu.chat); setRowMenu(null); }}>Rename</MenuItem>
          <MenuItem icon={<Pin size={16} />} onClick={() => {
            const target = rowMenu.chat;
            setRowMenu(null);
            void chats.updateFlags(target, { pinned: !target.pinned })
              .then(() => toast.success(target.pinned ? "Conversation unpinned." : "Conversation pinned."))
              .catch((error) => toast.error(error instanceof ApiError ? error.message : "Could not update conversation."));
          }}>{rowMenu.chat.pinned ? "Unpin" : "Pin"}</MenuItem>
          <MenuItem icon={rowMenu.chat.archived ? <ArchiveRestore size={16} /> : <Archive size={16} />} onClick={() => {
            const target = rowMenu.chat;
            const archived = !target.archived;
            setRowMenu(null);
            void chats.updateFlags(target, { archived })
              .then((updated) => {
                setArchivedChats((previous) => archived
                  ? [updated, ...previous.filter((item) => item.id !== updated.id)]
                  : previous.filter((item) => item.id !== updated.id));
                toast.success(archived ? "Conversation archived." : "Conversation restored.");
              })
              .catch((error) => toast.error(error instanceof ApiError ? error.message : "Could not update conversation."));
          }}>{rowMenu.chat.archived ? "Restore" : "Archive"}</MenuItem>
          <MenuItem icon={<Trash2 size={16} />} danger onClick={() => { chats.askDelete(rowMenu.chat); setRowMenu(null); }}>Delete</MenuItem>
        </Menu>
      )}
      {accountMenu && (
        <Menu anchor={accountMenu} onClose={() => setAccountMenu(null)} side="top">
          <MenuItem icon={<Settings size={16} />} onClick={() => { navigate("/settings"); setAccountMenu(null); }}>Settings</MenuItem>
          <MenuSep />
          <MenuLabel>Theme</MenuLabel>
          {THEMES.map(({ id, label, icon: Icon }) => (
            <MenuItem key={id} icon={<Icon size={16} />} onClick={() => setTheme(id)}>
              <span className="mi-row">{label}{theme === id && <Check size={15} />}</span>
            </MenuItem>
          ))}
          <MenuSep />
          <MenuItem icon={<LogOut size={16} />} onClick={signOut}>Sign out</MenuItem>
        </Menu>
      )}

      <main className="main"><Outlet /></main>
    </div>
  );
}

function ConversationRow({ conversation, searchResults, lifeConversationId, onMenu }: {
  conversation: Conversation;
  searchResults: SearchResult[];
  lifeConversationId: string | null;
  onMenu: (element: HTMLElement) => void;
}) {
  const match = searchResults.find((result) => result.conversation.id === conversation.id);
  const to = conversation.kind === "life" || conversation.id === lifeConversationId
    ? `/life/chat/${conversation.id}`
    : `/chat/${conversation.id}`;
  return (
    <div className="chat-row">
      <NavLink to={to} className={({ isActive }) => `chat-link ${isActive ? "active" : ""}`} title={conversation.title}>
        <span>{conversation.pinned && <Pin size={12} aria-label="Pinned" />} {conversation.title}</span>
      </NavLink>
      <button className="icon-btn sm chat-more" aria-label={`Options for ${conversation.title}`} onClick={(event) => onMenu(event.currentTarget)}>
        <MoreHorizontal size={16} />
      </button>
      {match && <p className="search-match">{match.snippet}</p>}
    </div>
  );
}
